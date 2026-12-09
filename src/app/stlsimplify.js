// STL pesanti: lettura, unione dei vertici e semplificazione (meshoptimizer) prima dell'import.
import { MeshoptSimplifier } from 'meshoptimizer';

export const HEAVY_TRIANGLES = 20000;
/** Livelli proposti: numero di triangoli obiettivo (si mostrano solo quelli sotto l'originale). */
export const LEVELS = [['light', 'Leggero', 5000], ['medium', 'Medio', 20000], ['detail', 'Dettagliato', 50000]];

/** STL binario o testuale → triangoli come coordinate in fila (9 numeri per triangolo). */
export function parseSTL(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength >= 84) {
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === buf.byteLength) {
      const out = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) {
        const o = 84 + i * 50 + 12;
        for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(o + k * 4, true);
      }
      return out;
    }
  }
  const text = new TextDecoder().decode(buf);
  const nums = [];
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  let m;
  while ((m = re.exec(text))) nums.push(+m[1], +m[2], +m[3]);
  if (!nums.length || nums.length % 9) throw new Error('File STL non leggibile');
  return new Float32Array(nums);
}

/** Unisce i vertici ripetuti (nell'STL ogni triangolo ha i suoi): serve per semplificare senza strappi. */
export function weld(tri) {
  const map = new Map();
  const pos = [];
  const idx = new Uint32Array(tri.length / 3);
  const q = 1e4; // 0,1 µm
  for (let i = 0; i < tri.length; i += 3) {
    const k = `${Math.round(tri[i] * q)},${Math.round(tri[i + 1] * q)},${Math.round(tri[i + 2] * q)}`;
    let v = map.get(k);
    if (v === undefined) { v = pos.length / 3; map.set(k, v); pos.push(tri[i], tri[i + 1], tri[i + 2]); }
    idx[i / 3] = v;
  }
  return { positions: new Float32Array(pos), indices: idx };
}

/** Versioni alleggerite: [{ key, label, triangles, errorMm, indices }] più l'originale. */
export async function simplifyLevels(mesh) {
  await MeshoptSimplifier.ready;
  const total = mesh.indices.length / 3;
  const scale = MeshoptSimplifier.getScale(mesh.positions, 3);
  const out = [];
  for (const [key, label, target] of LEVELS) {
    if (target >= total) continue;
    const [idx, err] = MeshoptSimplifier.simplify(mesh.indices, mesh.positions, 3, target * 3, 1, []);
    out.push({ key, label, triangles: idx.length / 3, errorMm: err * scale, indices: idx });
  }
  out.push({ key: 'original', label: 'Originale', triangles: total, errorMm: 0, indices: mesh.indices });
  return out;
}

/** Mesh indicizzata → STL binario. */
export function toBinarySTL(positions, indices) {
  const n = indices.length / 3;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    dv.setFloat32(o, nx / l, true); dv.setFloat32(o + 4, ny / l, true); dv.setFloat32(o + 8, nz / l, true);
    o += 12;
    for (const v of [a, b, c]) { dv.setFloat32(o, positions[v], true); dv.setFloat32(o + 4, positions[v + 1], true); dv.setFloat32(o + 8, positions[v + 2], true); o += 12; }
    o += 2;
  }
  return new Uint8Array(buf);
}
