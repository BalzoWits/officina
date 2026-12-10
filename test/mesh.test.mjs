// Corpi a mesh (Manifold): STL pesante importato come mesh, taglio veloce con un corpo disegnato.
import opencascade from 'replicad-opencascadejs';
import Manifold from 'manifold-3d';
import * as R from 'replicad';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { Kernel, setManifoldWasm, isMesh } from '../src/worker/kernel.js';
import { findRegions } from '../src/shared/profiles.js';
R.setOC(await opencascade());
const mf = await Manifold(); mf.setup(); setManifoldWasm(mf);

// sfera STL 80.000 triangoli con triangoli rivolti all'interno (come certi file reali)
function sphereStl(r, segU, segV) {
  const tris = [];
  const P = (u, v) => [r * Math.sin(v) * Math.cos(u), r * Math.sin(v) * Math.sin(u), r * Math.cos(v)];
  for (let i = 0; i < segU; i++) for (let j = 0; j < segV; j++) {
    const u0 = (i / segU) * 2 * Math.PI, u1 = ((i + 1) / segU) * 2 * Math.PI, v0 = (j / segV) * Math.PI, v1 = ((j + 1) / segV) * Math.PI;
    const a = P(u0, v0), b = P(u1, v0), c = P(u1, v1), d = P(u0, v1);
    if (j > 0) tris.push([a, b, c]);
    if (j < segV - 1) tris.push([a, c, d]);
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => { let o = 84 + k * 50 + 12; for (const p of t) for (const x of p) { buf.writeFloatLE(x, o); o += 4; } });
  return buf;
}
const stl = sphereStl(20, 200, 200);
const P = (id, x, y) => ({ id, type: 'point', x, y, fixed: false });
const L = (id, a, b) => ({ id, type: 'line', p1_id: a, p2_id: b });
const geo = [P('a', 0, -15), P('b', 30, -15), P('c', 30, 15), P('d', 0, 15), L('l1', 'a', 'b'), L('l2', 'b', 'c'), L('l3', 'c', 'd'), L('l4', 'd', 'a')];
const reg = findRegions(geo);
const doc = { params: [], features: [
  { id: 'imp', type: 'import', format: 'stl', fname: 'sfera.stl', data: stl.toString('base64'), hash: 'sf' },
  { id: 's1', type: 'sketch', plane: { std: 'XY' }, geo },
  { id: 'box', type: 'extrude', sketch: 's1', regions: [{ key: reg[0].key, seed: reg[0].sample }], dist: '30', op: 'new' },
  { id: 'co', type: 'combine', target: 'box', tools: ['imp'], op: 'cut', keep: false },
] };
const k = new Kernel();
let t = Date.now();
const r1 = await k.rebuild(doc, 1);
const sph = r1.st.bodies.get('imp').shape;
assert.ok(isMesh(sph), 'STL pesante importato come mesh');
assert.ok(Math.abs(sph.volume() - (4 / 3) * Math.PI * 8000) < 0.01 * 33510, 'volume sfera (orientamento corretto) ' + sph.volume());
console.log('ok STL 80.000 triangoli come mesh in', Date.now() - t, 'ms, volume', sph.volume().toFixed(0));
t = Date.now();
const r = await k.rebuild(doc);
assert.deepEqual(r.errors, {});
const cut = r.st.bodies.get('box').shape;
assert.ok(isMesh(cut), 'risultato a mesh');
// confronto con il taglio esatto di OpenCascade su una sfera vera
const exact = R.makeBaseBox(30, 30, 30).translate(15, 0, 0).cut(R.makeSphere(20));
const ve = R.measureVolume(exact);
assert.ok(Math.abs(cut.volume() - ve) < 0.005 * ve, `volume taglio ${cut.volume().toFixed(0)} vs esatto ${ve.toFixed(0)}`);
console.log('ok Combina → Taglia con la mesh in', Date.now() - t, 'ms, volume', cut.volume().toFixed(0), 'esatto', ve.toFixed(0));
