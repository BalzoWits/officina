// Import STL: i triangoli diventano un solido chiuso, con le facce complanari unite.
import opencascade from 'replicad-opencascadejs';
import * as R from 'replicad';
import assert from 'node:assert/strict';
import { Kernel } from '../src/worker/kernel.js';
import { toBinarySTL, weld, parseSTL } from '../src/app/stlsimplify.js';
R.setOC(await opencascade());
const v = [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0], [0, 0, 20], [20, 0, 20], [20, 20, 20], [0, 20, 20]];
const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const stl = toBinarySTL(new Float32Array(v.flat()), new Uint32Array(f.flat()));
const back = weld(parseSTL(stl.buffer));
assert.equal(back.positions.length / 3, 8, 'vertici uniti');
for (const [name, faces] of [['cubo', f], ['cubo rovesciato', f.map(([a, b, c]) => [a, c, b])]]) {
  const bytes = toBinarySTL(new Float32Array(v.flat()), new Uint32Array(faces.flat()));
  const k = new Kernel();
  const r = await k.rebuild({ params: [], features: [{ id: 'i', type: 'import', format: 'stl', fname: 'cubo.stl', data: Buffer.from(bytes).toString('base64'), hash: name }] });
  assert.deepEqual(r.errors, {});
  const s = r.st.bodies.get('i').shape;
  assert.equal(s.faces.length, 6, name + ': facce');
  assert.ok(Math.abs(R.measureVolume(s) - 8000) < 1e-6, name + ': volume');
  console.log('ok import STL', name);
}
