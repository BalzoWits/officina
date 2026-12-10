// Kernel parametrico: riesegue lo storico delle feature con OpenCascade (replicad).
// Ogni passo è in cache: se cambia una feature, si riparte da lì.
import * as R from 'replicad';
import { evaluate, evalParams } from '../shared/expr.js';
import { findRegions, matchRegion } from '../shared/profiles.js';

import { add, sub, mul, dot, cross, len, norm, STD_FRAMES, frameFromNormal, to3 } from '../shared/frames.js';

const tup = (v) => (Array.isArray(v) ? v : v.toTuple());
const AXES = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const toPlane = (fr) => new R.Plane(fr.o, fr.x, fr.n);

// ---------- hash ----------
function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// ---------- disegni 2D dai profili ----------
function loopDrawing(segs) {
  if (segs.length === 1 && segs[0].k === 'circle') return R.drawCircle(segs[0].r).translate(segs[0].c[0], segs[0].c[1]);
  if (segs.length === 1 && segs[0].k === 'arc') return R.drawCircle(segs[0].r).translate(segs[0].c[0], segs[0].c[1]);
  let pen = R.draw(segs[0].a);
  let cur = segs[0].a;
  const d2 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  segs.forEach((s, i) => {
    const last = i === segs.length - 1;
    // pezzi nulli (restano da incroci quasi coincidenti): si saltano, tranne l'ultimo che chiude
    if (d2(cur, s.b) < 1e-6 && !last) return;
    if (s.k === 'arc') {
      const chord = d2(cur, s.b);
      const sag = chord > 1e-9 ? Math.abs((s.b[0] - cur[0]) * (s.m[1] - cur[1]) - (s.b[1] - cur[1]) * (s.m[0] - cur[0])) / chord : 0;
      // archi minuscoli o quasi piatti: OpenCascade non riesce a costruirli, diventano segmenti
      if (chord > 1e-4 && sag > 1e-6) {
        try { pen = pen.threePointsArcTo(s.b, s.m); cur = s.b; return; } catch { /* sotto: segmento */ }
      }
    }
    if (!(last && d2(cur, segs[0].a) < 1e-6)) pen = pen.lineTo(s.b);
    cur = s.b;
  });
  return pen.close();
}
function regionDrawing(rg) {
  let d = loopDrawing(rg.segs);
  for (const h of rg.holes) d = d.cut(loopDrawing(h));
  return d;
}

// ---------- informazioni per la selezione ----------
/**
 * Facce o spigoli distinti di una forma in tempo lineare (raggruppati per codice hash, confronto vero solo
 * sulle collisioni). I getter .faces/.edges di replicad sono quadratici: su un STL da migliaia di triangoli
 * impiegavano decine di secondi.
 */
function topoList(shape, kind) {
  const oc = R.getOC();
  const ex = new oc.TopExp_Explorer(shape.wrapped, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const list = [];
  const buckets = new Map();
  for (; ex.More(); ex.Next()) {
    const s = ex.Current();
    const h = oc.ReplicadShapeHasher.HashCode(s, 2147483647);
    let b = buckets.get(h);
    if (!b) { b = []; buckets.set(h, b); }
    if (b.some((i) => list[i].wrapped.IsSame(s))) continue;
    b.push(list.length);
    list.push(R.cast(s));
  }
  return list;
}

function shapeInfo(shape) {
  const faces = topoList(shape, 'TopAbs_FACE');
  const edges = topoList(shape, 'TopAbs_EDGE');
  const faceInfo = faces.map((f) => {
    const c = tup(f.center);
    let n = null;
    try { n = tup(f.normalAt(c)); } catch { /* superficie degenere */ }
    return { t: f.geomType, c, n };
  });
  const buckets = new Map();
  edges.forEach((e, i) => {
    const k = e.hashCode;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(i);
  });
  const adj = edges.map(() => []);
  faces.forEach((f, fi) => {
    for (const e of f.edges) {
      const list = buckets.get(e.hashCode) || [];
      for (const i of list) if (edges[i].isSame(e)) { if (!adj[i].includes(fi)) adj[i].push(fi); break; }
    }
  });
  const edgeInfo = edges.map((e, i) => {
    let m = [0, 0, 0], d = [0, 0, 0], circ = null;
    try {
      m = tup(e.pointAt(0.5));
      d = tup(e.tangentAt(0.5));
      if (e.geomType === 'CIRCLE') circ = circleOf(e);
    } catch { /* spigolo degenere */ }
    return {
      t: e.geomType, m, d, circ,
      f: adj[i].map((fi) => {
        let n = faceInfo[fi].n;
        // su una faccia piana la normale è la stessa ovunque: si evita il calcolo (migliaia di volte su un STL)
        if (faceInfo[fi].t !== 'PLANE') { try { n = tup(faces[fi].normalAt(m)); } catch { /* */ } }
        return { i: fi, n };
      }),
    };
  });
  return { faces, edges, faceInfo, edgeInfo };
}

function circleOf(e) {
  const a = tup(e.pointAt(0)), b = tup(e.pointAt(0.33)), c = tup(e.pointAt(0.66));
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac);
  const n2 = dot(n, n);
  if (n2 < 1e-18) return null;
  const t = add(mul(cross(n, ab), dot(ac, ac)), mul(cross(ac, n), dot(ab, ab)));
  const center = add(a, mul(t, 1 / (2 * n2)));
  return { c: center, n: norm(n), r: len(sub(a, center)) };
}

// cache delle info per forma (le forme non cambiano: sono immutabili per noi)
const infoCache = new WeakMap();
/** Oltre questo numero di facce (tipicamente un STL) il corpo si seleziona solo intero. */
export const LIGHT_FACES = 1500;
function faceCount(shape) {
  const oc = R.getOC();
  const ex = new oc.TopExp_Explorer(shape.wrapped, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let n = 0;
  for (; ex.More() && n <= LIGHT_FACES; ex.Next()) n++;
  return n;
}
function infoOf(shape) {
  let inf = infoCache.get(shape);
  if (!inf) {
    inf = isMesh(shape) || faceCount(shape) > LIGHT_FACES ? { light: true, faces: [], edges: [], faceInfo: [], edgeInfo: [] } : shapeInfo(shape);
    infoCache.set(shape, inf);
  }
  return inf;
}
const LIGHT_MSG = 'Questo corpo viene da un STL (o ha migliaia di facce): si seleziona solo intero, non le sue facce o i suoi spigoli';

// ---------- risoluzione dei riferimenti geometrici ----------
function distTo(shape, p) {
  try { return R.measureDistanceBetween(shape, R.makeVertex(p)); } catch { return Infinity; }
}

function resolveFaceIdx(shape, ref) {
  const inf = infoOf(shape);
  if (inf.light) throw new Error(LIGHT_MSG);
  let best = -1, bestS = Infinity;
  inf.faces.forEach((f, i) => {
    const fi = inf.faceInfo[i];
    let s = distTo(f, ref.p);
    if (ref.t && fi.t !== ref.t) s += 50;
    if (ref.n) {
      let n = fi.n;
      try { n = tup(f.normalAt(ref.p)); } catch { /* */ }
      if (n) s += 30 * (1 - dot(n, ref.n));
    }
    if (s < bestS) { bestS = s; best = i; }
  });
  return best;
}
export function resolveFace(shape, ref) {
  const i = resolveFaceIdx(shape, ref);
  return i < 0 ? null : infoOf(shape).faces[i];
}

function resolveEdgeIdx(shape, ref) {
  const inf = infoOf(shape);
  if (inf.light) throw new Error(LIGHT_MSG);
  const near = [];
  inf.edges.forEach((e, i) => {
    const d = distTo(e, ref.p);
    const ei = inf.edgeInfo[i];
    const par = ref.d ? Math.abs(dot(ei.d, ref.d)) : 1;
    near.push({ i, d, par });
  });
  // corrispondenza esatta: passa dal punto medio salvato
  const exact = near.filter((x) => x.d < 1e-4 && x.par > 0.99);
  if (exact.length === 1) return exact[0].i;
  // via facce adiacenti
  if (ref.f && ref.f.length === 2) {
    const fa = resolveFaceIdx(shape, { p: ref.p, n: ref.f[0].n, t: ref.f[0].t });
    const fb = resolveFaceIdx(shape, { p: ref.p, n: ref.f[1].n, t: ref.f[1].t });
    if (fa >= 0 && fb >= 0 && fa !== fb) {
      const common = near.filter((x) => {
        const adj = inf.edgeInfo[x.i].f.map((f) => f.i);
        return adj.includes(fa) && adj.includes(fb);
      });
      if (common.length) {
        common.sort((a, b) => a.d - b.d);
        return common[0].i;
      }
    }
  }
  near.sort((a, b) => (a.d + 20 * (1 - a.par)) - (b.d + 20 * (1 - b.par)));
  return near.length ? near[0].i : -1;
}
export function resolveEdge(shape, ref) {
  const i = resolveEdgeIdx(shape, ref);
  return i < 0 ? null : infoOf(shape).edges[i];
}

// ---------- stato ----------
function cloneState(st) {
  return { bodies: new Map(st.bodies), tools: new Map(st.tools), frames: new Map(st.frames), n: st.n, order: st.order.slice() };
}
const emptyState = () => ({ bodies: new Map(), tools: new Map(), frames: new Map(), n: 0, order: [] });

function addBody(st, id, shape, name) {
  st.n += 1;
  st.bodies.set(id, { shape, name: name || `Corpo ${st.n}` });
  st.order.push(id);
}
function setBody(st, id, shape) {
  const b = st.bodies.get(id);
  st.bodies.set(id, { ...b, shape });
}
function removeBody(st, id) {
  st.bodies.delete(id);
  st.order = st.order.filter((x) => x !== id);
}
function lastBody(st) { return st.order[st.order.length - 1] || null; }
function bodyOf(st, id) {
  const b = st.bodies.get(id);
  if (!b) throw new Error('Corpo non trovato');
  return b;
}
// ---------- corpi a mesh (Manifold) ----------
// Gli STL pesanti restano mesh: le booleane con una mesh le fa Manifold (frazioni di secondo),
// mentre OpenCascade sui modelli a triangoli può impiegare minuti.
let MANIFOLD = null;
export function setManifoldWasm(w) { MANIFOLD = w; R.setManifold(w); }
export const isMesh = (s) => !!s && !!R.MeshShape && s instanceof R.MeshShape;
const toMesh = (s) => (isMesh(s) ? s : s.meshShape({ tolerance: 0.01, angularTolerance: 0.1 }));
function boolOp(a, b, op) {
  if (isMesh(a) || isMesh(b)) {
    const A = toMesh(a), B = toMesh(b);
    return op === 'cut' ? A.cut(B) : op === 'intersect' ? A.intersect(B) : A.fuse(B);
  }
  return op === 'cut' ? a.cut(b) : op === 'intersect' ? a.intersect(b) : a.fuse(b);
}

/** STL binario → mesh Manifold (vertici uniti, triangoli girati se orientati verso l'interno). null se non è un solido chiuso. */
function stlToMesh(bin) {
  if (!MANIFOLD) return null;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  if (bin.byteLength < 84) return null;
  const n = dv.getUint32(80, true);
  if (84 + n * 50 !== bin.byteLength) return null;
  const map = new Map();
  const pos = [];
  const tri = new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      const o = 84 + i * 50 + 12 + j * 12;
      const x = dv.getFloat32(o, true), y = dv.getFloat32(o + 4, true), z = dv.getFloat32(o + 8, true);
      const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
      let v = map.get(key);
      if (v === undefined) { v = pos.length / 3; map.set(key, v); pos.push(x, y, z); }
      tri[i * 3 + j] = v;
    }
  }
  // volume con segno: negativo = triangoli orientati verso l'interno
  let vol = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i] * 3, b = tri[i + 1] * 3, c = tri[i + 2] * 3;
    vol += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let i = 0; i < tri.length; i += 3) { const t = tri[i + 1]; tri[i + 1] = tri[i + 2]; tri[i + 2] = t; }
  try {
    const mesh = new MANIFOLD.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: tri });
    mesh.merge();
    const man = new MANIFOLD.Manifold(mesh);
    if (man.isEmpty()) return null;
    return new R.MeshShape(man);
  } catch { return null; }
}

function isEmpty(shape) {
  if (isMesh(shape)) return shape.isEmpty;
  try { return !shape || shape.isNull || (shape.solids && shape.solids.length === 0 && shape.faces.length === 0); } catch { return true; }
}
function bboxOverlap(a, b) {
  try { return !a.boundingBox.isOut(b.boundingBox); } catch { return true; }
}

/** Applica una forma "utensile" ai corpi secondo l'operazione. */
function applyOp(st, f, tool, op, defaultTarget, newId) {
  const targets = (f.targets && f.targets.length ? f.targets : null);
  if (op === 'new' || (op === 'join' && !st.bodies.size)) {
    addBody(st, newId || f.id, tool);
    return { op: 'new', targets: [newId || f.id] };
  }
  if (op === 'join') {
    const t = (targets && targets[0]) || defaultTarget || lastBody(st);
    const b = bodyOf(st, t);
    setBody(st, t, boolOp(b.shape, tool, 'join'));
    return { op, targets: [t] };
  }
  if (op === 'cut' || op === 'intersect') {
    let ids = targets || (op === 'cut' ? [...st.bodies.keys()] : [defaultTarget || lastBody(st)]);
    ids = ids.filter((id) => st.bodies.has(id));
    const touched = [];
    for (const id of ids) {
      const b = st.bodies.get(id);
      if (op === 'cut' && !bboxOverlap(b.shape, tool)) continue;
      let r;
      try { r = boolOp(b.shape, tool, op); } catch (e) { throw new Error(`Operazione fallita su ${b.name}`); }
      if (isEmpty(r)) removeBody(st, id); else setBody(st, id, r);
      touched.push(id);
    }
    return { op, targets: touched };
  }
  throw new Error(`Operazione sconosciuta: ${op}`);
}

// ---------- feature ----------
function sketchRegions(ctx, sketchId) {
  let r = ctx.regionCache.get(sketchId);
  if (!r) {
    const sk = ctx.doc.features.find((x) => x.id === sketchId);
    if (!sk) throw new Error('Schizzo non trovato');
    r = findRegions(sk.geo);
    ctx.regionCache.set(sketchId, r);
  }
  return r;
}

function profileSketch(st, ctx, f) {
  const fr = st.frames.get(f.sketch);
  if (!fr) throw new Error('Lo schizzo non è disponibile in questo punto della cronologia');
  const regions = sketchRegions(ctx, f.sketch);
  const picked = (f.regions || []).map((ref) => matchRegion(regions, ref)).filter(Boolean);
  if (!picked.length) throw new Error('Nessun profilo selezionato');
  const uniq = [...new Set(picked)];
  // ogni regione resta un disegno a sé: le unioni 2D con archi falliscono spesso,
  // si uniscono poi i solidi in 3D (operazione robusta in OpenCascade)
  return { drawings: uniq.map(regionDrawing), frame: fr.frame, body: fr.body };
}

/** Un solido per regione, poi l'unione. */
function solidOfRegions(drawings, make) {
  let out = null;
  for (const d of drawings) { const s = make(d.clone()); out = out ? out.fuse(s) : s; }
  return out;
}

const FEATURES = {
  sketch(st, f, ctx) {
    let frame, body = null;
    const off = ctx.ev(f.offset ?? 0);
    if (f.plane && f.plane.face) {
      const b = bodyOf(st, f.plane.face.body);
      const face = resolveFace(b.shape, f.plane.face);
      if (!face || face.geomType !== 'PLANE') throw new Error('La faccia dello schizzo non è piana');
      const n = tup(face.normalAt(tup(face.center)));
      frame = frameFromNormal(n, tup(face.center));
      body = f.plane.face.body;
    } else {
      frame = STD_FRAMES[(f.plane && f.plane.std) || 'XY'];
    }
    if (off) frame = { ...frame, o: add(frame.o, mul(frame.n, off)) };
    st.frames.set(f.id, { frame, body });
  },

  extrude(st, f, ctx) {
    const { drawings, frame, body } = profileSketch(st, ctx, f);
    let d1 = ctx.ev(f.dist);
    let d2 = f.mode === 'two' ? ctx.ev(f.dist2) : 0;
    let dir = frame.n;
    if (f.flip) dir = mul(dir, -1);
    if (d1 < 0) { d1 = -d1; dir = mul(dir, -1); }
    if (Math.abs(d1) < 1e-9 && f.mode !== 'two') throw new Error('Distanza nulla');
    const mk = (dist, direction, shift) => {
      const pl = new R.Plane(add(frame.o, shift), frame.x, frame.n);
      return solidOfRegions(drawings, (d) => d.sketchOnPlane(pl).extrude(dist, { extrusionDirection: direction }));
    };
    let tool;
    if (f.mode === 'sym') tool = mk(d1, dir, mul(dir, -d1 / 2));
    else if (f.mode === 'two') {
      const parts = [];
      if (d1 > 1e-9) parts.push(mk(d1, dir, [0, 0, 0]));
      if (Math.abs(d2) > 1e-9) parts.push(mk(Math.abs(d2), mul(dir, -Math.sign(d2) || -1), [0, 0, 0]));
      if (!parts.length) throw new Error('Distanze nulle');
      tool = parts.length === 2 ? parts[0].fuse(parts[1]) : parts[0];
    } else tool = mk(d1, dir, [0, 0, 0]);
    const res = applyOp(st, f, tool, f.op || 'new', body);
    st.tools.set(f.id, { tool, ...res });
  },

  revolve(st, f, ctx) {
    const { drawings, frame, body } = profileSketch(st, ctx, f);
    let origin, axis;
    if (f.axis && f.axis.line) {
      const sk = ctx.doc.features.find((x) => x.id === f.sketch);
      const ln = sk.geo.find((g) => g.id === f.axis.line);
      if (!ln) throw new Error("L'asse non esiste più nello schizzo");
      const p = (id) => { const q = sk.geo.find((g) => g.id === id); return [q.x, q.y]; };
      const a = to3(frame, p(ln.p1_id)), b = to3(frame, p(ln.p2_id));
      origin = a; axis = norm(sub(b, a));
    } else {
      origin = [0, 0, 0];
      axis = AXES[(f.axis && f.axis.world) || 'Z'];
    }
    let angle = ctx.ev(f.angle ?? 360);
    if (f.flip) angle = -angle;
    if (Math.abs(angle) < 1e-9) throw new Error('Angolo nullo');
    const tool = solidOfRegions(drawings, (d) => d.sketchOnPlane(toPlane(frame)).revolve(axis, { origin, angle }));
    const res = applyOp(st, f, tool, f.op || 'new', body);
    st.tools.set(f.id, { tool, ...res });
  },

  fillet(st, f, ctx) { edgeMod(st, f, ctx, 'fillet'); },
  chamfer(st, f, ctx) { edgeMod(st, f, ctx, 'chamfer'); },

  shell(st, f, ctx) {
    if (!f.faces || !f.faces.length) throw new Error('Seleziona almeno una faccia da aprire');
    const bid = f.faces[0].body;
    const b = bodyOf(st, bid);
    const faces = f.faces.filter((r) => r.body === bid).map((r) => resolveFace(b.shape, r)).filter(Boolean);
    const t = ctx.ev(f.t);
    if (!(t > 0)) throw new Error('Spessore non valido');
    // in replicad lo spessore positivo svuota verso l'interno
    const r = b.shape.shell(f.outside ? -t : t, (ff) => ff.inList(faces));
    // OpenCascade a volte restituisce il solido invariato senza segnalare errori
    let same = false;
    try { const v0 = R.measureVolume(b.shape), v1 = R.measureVolume(r); same = Math.abs(v1 - v0) <= 1e-6 * Math.abs(v0); } catch { /* */ }
    if (same) throw new Error('Guscio non riuscito su questa geometria: prova a spostarlo prima dei raccordi nella cronologia');
    setBody(st, bid, r);
  },

  hole(st, f, ctx) {
    const fr = st.frames.get(f.sketch);
    if (!fr) throw new Error('Schizzo non disponibile');
    const sk = ctx.doc.features.find((x) => x.id === f.sketch);
    const used = new Set();
    for (const g of sk.geo) for (const k of ['p1_id', 'p2_id', 'c_id', 'start_id', 'end_id']) if (g[k]) used.add(g[k]);
    const pts = sk.geo.filter((g) => g.type === 'point' && !used.has(g.id) && !g.ref && !g.construction);
    if (!pts.length) throw new Error('Lo schizzo non ha punti per i fori');
    const dir = f.flip ? fr.frame.n : mul(fr.frame.n, -1);
    const dia = ctx.ev(f.dia);
    if (!(dia > 0)) throw new Error('Diametro non valido');
    let depth = ctx.ev(f.depth);
    if (f.through) {
      let diag = 1000;
      for (const b of st.bodies.values()) {
        try { const bb = b.shape.boundingBox.bounds; diag = Math.max(diag, len(sub(bb[1], bb[0])) * 2 + len(bb[0]) + len(bb[1])); } catch { /* */ }
      }
      depth = diag;
    }
    if (!(depth > 0)) throw new Error('Profondità non valida');
    const lead = 0.01;
    let tool = null;
    for (const p of pts) {
      const base = sub(to3(fr.frame, [p.x, p.y]), mul(dir, lead));
      let c = R.makeCylinder(dia / 2, depth + lead, base, dir);
      if (f.cbore) {
        const cd = ctx.ev(f.cdia), ch = ctx.ev(f.cdepth);
        if (cd > dia && ch > 0) c = c.fuse(R.makeCylinder(cd / 2, ch + lead, base, dir));
      }
      tool = tool ? tool.fuse(c) : c;
    }
    const res = applyOp(st, f, tool, 'cut', fr.body);
    st.tools.set(f.id, { tool, ...res });
  },

  pattern(st, f, ctx) {
    const xf = [];
    if (f.kind === 'circ') {
      const { origin, dir } = axisOf(st, f.axis, ctx);
      const n = Math.round(ctx.ev(f.n));
      const ang = ctx.ev(f.angle ?? 360);
      if (!(n >= 2)) throw new Error('Servono almeno 2 copie');
      const step = Math.abs(Math.abs(ang) - 360) < 1e-9 ? ang / n : ang / (n - 1);
      for (let k = 1; k < n; k++) xf.push((s) => s.clone().rotate(step * k, origin, dir));
    } else {
      const d1 = axisOf(st, f.d1, ctx).dir;
      const n1 = Math.round(ctx.ev(f.n1)), s1 = ctx.ev(f.s1);
      const use2 = f.d2 && f.d2 !== 'none' && f.d2.world !== 'none';
      const d2 = use2 ? axisOf(st, f.d2, ctx).dir : [0, 0, 0];
      const n2 = use2 ? Math.round(ctx.ev(f.n2)) : 1, s2 = use2 ? ctx.ev(f.s2) : 0;
      if (!(n1 >= 1 && n2 >= 1) || n1 * n2 < 2) throw new Error('Servono almeno 2 copie');
      for (let i = 0; i < n1; i++) for (let j = 0; j < n2; j++) {
        if (!i && !j) continue;
        const v = add(mul(d1, s1 * i), mul(d2, s2 * j));
        xf.push((s) => s.clone().translate(v));
      }
    }
    replicate(st, f, xf);
  },

  mirror(st, f, ctx) {
    let origin, n;
    if (f.plane && f.plane.face) {
      const b = bodyOf(st, f.plane.face.body);
      const face = resolveFace(b.shape, f.plane.face);
      if (!face || face.geomType !== 'PLANE') throw new Error('Serve una faccia piana');
      origin = tup(face.center);
      n = tup(face.normalAt(origin));
    } else {
      const fr = STD_FRAMES[(f.plane && f.plane.std) || 'YZ'];
      origin = fr.o; n = fr.n;
    }
    replicate(st, f, [(s) => s.clone().mirror(n, origin)]);
  },

  combine(st, f) {
    const t = bodyOf(st, f.target);
    let shape = t.shape;
    const tools = (f.tools || []).filter((id) => id !== f.target);
    if (!tools.length) throw new Error('Seleziona i corpi utensile');
    for (const id of tools) {
      const b = bodyOf(st, id);
      shape = boolOp(shape, b.shape, f.op === 'cut' || f.op === 'intersect' ? f.op : 'join');
    }
    if (isEmpty(shape)) removeBody(st, f.target); else setBody(st, f.target, shape);
    if (!f.keep) for (const id of tools) removeBody(st, id);
  },

  move(st, f, ctx) {
    for (const id of f.bodies || []) {
      const b = bodyOf(st, id);
      let s = b.shape.clone();
      const ang = ctx.ev(f.angle ?? 0);
      if (Math.abs(ang) > 1e-12) s = s.rotate(ang, [ctx.ev(f.cx ?? 0), ctx.ev(f.cy ?? 0), ctx.ev(f.cz ?? 0)], AXES[f.raxis || 'Z']);
      const v = [ctx.ev(f.dx ?? 0), ctx.ev(f.dy ?? 0), ctx.ev(f.dz ?? 0)];
      if (len(v) > 1e-12) s = s.translate(v);
      // i triangoli del file STL seguono lo spostamento: niente ridisegno pesante del motore
      const dm = displayMeshes.get(b.shape);
      if (dm) displayMeshes.set(s, moveMesh(dm, ang, [ctx.ev(f.cx ?? 0), ctx.ev(f.cy ?? 0), ctx.ev(f.cz ?? 0)], AXES[f.raxis || 'Z'], v));
      setBody(st, id, s);
    }
  },

  async import(st, f, ctx) {
    let shape = ctx.importCache.get(f.id + ':' + f.hash);
    if (!shape) {
      const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const blob = new Blob([bin]);
      const heavy = f.format === 'stl' && bin.byteLength >= 84 && new DataView(bin.buffer, bin.byteOffset).getUint32(80, true) > LIGHT_FACES;
      shape = heavy ? stlToMesh(bin) : null;
      if (!shape) shape = f.format === 'step' ? await R.importSTEP(blob) : stlToSolid(bin);
      if (f.format === 'stl' && !isMesh(shape)) { try { stlMeshes.set(shape, stlDisplayMesh(bin, flippedStl.has(shape))); } catch { /* si disegna col motore */ } }
      ctx.importCache.set(f.id + ':' + f.hash, shape);
    }
    const copy = shape.clone();
    if (stlMeshes.has(shape)) displayMeshes.set(copy, stlMeshes.get(shape));
    addBody(st, f.id, copy, f.fname ? f.fname.replace(/\.[^.]+$/, '') : undefined);
  },
};

/**
 * STL → solido. Il lettore di OpenCascade restituisce un insieme di triangoli sciolti: si "cuciono" in un guscio,
 * il guscio chiuso diventa un solido (girato se i triangoli erano orientati verso l'interno) e le facce
 * complanari si uniscono (un cubo da STL torna ad avere 6 facce, raccordabili).
 */
function stlToSolid(bin) {
  const oc = R.getOC();
  const name = `/imp-${Date.now()}-${Math.random().toString(36).slice(2)}.stl`;
  oc.FS.writeFile(name, bin);
  try {
    const reader = new oc.StlAPI_Reader();
    const raw = new oc.TopoDS_Shell();
    if (!reader.Read(raw, name)) throw new Error('File STL non leggibile');
    const sew = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
    sew.Add(raw);
    sew.Perform(new oc.Message_ProgressRange());
    const sewed = sew.SewedShape();
    const solids = [];
    let anyFlip = false;
    const ex = new oc.TopExp_Explorer(sewed, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next()) {
      try {
        const ms = new oc.BRepBuilderAPI_MakeSolid();
        ms.Add(oc.TopoDS.Shell(ex.Current()));
        let s = R.cast(ms.Solid());
        if (R.measureVolume(s) < 0) { s = R.cast(s.wrapped.Reversed()); anyFlip = true; }
        try { s = s.simplify(); } catch { /* facce lasciate a triangoli */ }
        solids.push(s);
      } catch { /* guscio aperto: lo si salta */ }
    }
    if (!solids.length) return R.cast(sewed); // superficie aperta: si vede ma non entra nelle booleane
    const out = solids.length === 1 ? solids[0] : R.makeCompound(solids);
    if (anyFlip) flippedStl.add(out);
    return out;
  } finally {
    try { oc.FS.unlink(name); } catch { /* */ }
  }
}

// triangoli da disegnare per i corpi importati da STL: con decine di migliaia di facce il disegno del motore
// esaurisce la memoria, mentre i triangoli del file sono già pronti
const stlMeshes = new WeakMap();
export const displayMeshes = new WeakMap();
const flippedStl = new WeakSet();
/** Rotazione (gradi, attorno a centro e asse) poi traslazione, applicate ai triangoli da disegnare. */
function moveMesh(dm, angDeg, c, axis, v) {
  const a = (angDeg * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const [ux, uy, uz] = axis;
  // matrice di rotazione di Rodrigues
  const M = [
    co + ux * ux * (1 - co), ux * uy * (1 - co) - uz * si, ux * uz * (1 - co) + uy * si,
    uy * ux * (1 - co) + uz * si, co + uy * uy * (1 - co), uy * uz * (1 - co) - ux * si,
    uz * ux * (1 - co) - uy * si, uz * uy * (1 - co) + ux * si, co + uz * uz * (1 - co),
  ];
  const vertices = new Float32Array(dm.vertices.length), normals = new Float32Array(dm.normals.length);
  for (let i = 0; i < dm.vertices.length; i += 3) {
    const x = dm.vertices[i] - c[0], y = dm.vertices[i + 1] - c[1], z = dm.vertices[i + 2] - c[2];
    vertices[i] = M[0] * x + M[1] * y + M[2] * z + c[0] + v[0];
    vertices[i + 1] = M[3] * x + M[4] * y + M[5] * z + c[1] + v[1];
    vertices[i + 2] = M[6] * x + M[7] * y + M[8] * z + c[2] + v[2];
    const nx = dm.normals[i], ny = dm.normals[i + 1], nz = dm.normals[i + 2];
    normals[i] = M[0] * nx + M[1] * ny + M[2] * nz;
    normals[i + 1] = M[3] * nx + M[4] * ny + M[5] * nz;
    normals[i + 2] = M[6] * nx + M[7] * ny + M[8] * nz;
  }
  return { vertices, normals, triangles: dm.triangles };
}

function stlDisplayMesh(bin, flip) {
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const n = dv.getUint32(80, true);
  if (84 + n * 50 !== bin.byteLength) throw new Error('STL non binario');
  const vertices = new Float32Array(n * 9), normals = new Float32Array(n * 9), triangles = new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12;
    const v = [];
    for (let k = 0; k < 9; k++) v.push(dv.getFloat32(o + k * 4, true));
    // i triangoli rovesciati (orientati verso l'interno) si girano come il solido
    const order = flip ? [0, 2, 1] : [0, 1, 2];
    order.forEach((src, j) => { for (let c = 0; c < 3; c++) vertices[i * 9 + j * 3 + c] = v[src * 3 + c]; });
    const a = vertices.subarray(i * 9, i * 9 + 3), b = vertices.subarray(i * 9 + 3, i * 9 + 6), c = vertices.subarray(i * 9 + 6, i * 9 + 9);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz) || 1;
    for (let j = 0; j < 3; j++) { normals[i * 9 + j * 3] = nx / l; normals[i * 9 + j * 3 + 1] = ny / l; normals[i * 9 + j * 3 + 2] = nz / l; triangles[i * 3 + j] = i * 3 + j; }
  }
  return { vertices, normals, triangles };
}

function edgeMod(st, f, ctx, kind) {
  if (!f.edges || !f.edges.length) throw new Error('Seleziona almeno uno spigolo');
  const v = ctx.ev(kind === 'fillet' ? f.r : f.d);
  if (!(v > 0)) throw new Error('Valore non valido');
  const groups = new Map();
  for (const r of f.edges) { if (!groups.has(r.body)) groups.set(r.body, []); groups.get(r.body).push(r); }
  for (const [bid, refs] of groups) {
    const b = bodyOf(st, bid);
    const list = [...new Set(refs.map((r) => resolveEdge(b.shape, r)).filter(Boolean))];
    if (!list.length) throw new Error('Spigoli non trovati');
    let r;
    try { r = b.shape[kind](v, (e) => e.inList(list)); } catch (e) { throw new Error(kind === 'fillet' ? 'Raccordo impossibile: prova un raggio più piccolo' : 'Smusso impossibile: prova una misura più piccola'); }
    setBody(st, bid, r);
  }
}

function axisOf(st, spec, ctx) {
  if (!spec || spec.world) return { origin: [0, 0, 0], dir: AXES[(spec && spec.world) || 'Z'] };
  if (spec.edge) {
    const b = bodyOf(st, spec.edge.body);
    const e = resolveEdge(b.shape, spec.edge);
    if (!e) throw new Error('Asse non trovato');
    if (e.geomType === 'CIRCLE') {
      const c = circleOf(e);
      return { origin: c.c, dir: c.n };
    }
    const a = tup(e.startPoint), z = tup(e.endPoint);
    return { origin: a, dir: norm(sub(z, a)) };
  }
  throw new Error('Asse non valido');
}

/** Ripete una feature (o un corpo) con le trasformazioni date. */
function replicate(st, f, xf) {
  const src = f.src || {};
  if (src.feature) {
    const t = st.tools.get(src.feature);
    if (!t) throw new Error('La feature sorgente non ha una forma ripetibile');
    let all = null;
    for (const fn of xf) { const c = fn(t.tool); all = all ? boolOp(all, c, 'join') : c; }
    if (t.op === 'new') {
      xf.forEach((fn, k) => addBody(st, `${f.id}:${k}`, fn(t.tool)));
    } else {
      applyOp(st, { ...f, targets: t.targets }, all, t.op, t.targets[0]);
    }
    return;
  }
  if (src.body) {
    const b = bodyOf(st, src.body);
    if (f.op === 'new') {
      xf.forEach((fn, k) => addBody(st, `${f.id}:${k}`, fn(b.shape), `${b.name} (${k + 2})`));
    } else {
      let s = b.shape;
      for (const fn of xf) s = boolOp(s, fn(b.shape), 'join');
      setBody(st, src.body, s);
    }
    return;
  }
  throw new Error('Scegli cosa ripetere');
}

// Le eccezioni di OpenCascade arrivano come numeri o WebAssembly.Exception: messaggio leggibile per tipo.
const FAIL = {
  extrude: 'Estrusione non riuscita: controlla il profilo e l\'operazione',
  revolve: 'Rivoluzione non riuscita: il profilo non deve attraversare l\'asse',
  fillet: 'Raccordo impossibile: prova un raggio più piccolo',
  chamfer: 'Smusso impossibile: prova una misura più piccola',
  shell: 'Guscio non riuscito su questa geometria (spessore troppo grande o corpo non unico)',
  hole: 'Foro non riuscito',
  pattern: 'Serie non riuscita',
  mirror: 'Specchio non riuscito',
  combine: 'Operazione booleana non riuscita',
  move: 'Spostamento non riuscito',
  import: 'File non leggibile',
};
export function errMessage(e, type) {
  const isOc = typeof e === 'number' || (typeof WebAssembly !== 'undefined' && WebAssembly.Exception && e instanceof WebAssembly.Exception);
  const msg = !isOc && e && e.message ? e.message : '';
  if (msg && !/^\[object|^\d+$|unreachable|out of bounds/i.test(msg)) return msg;
  return FAIL[type] || 'Operazione non riuscita in OpenCascade';
}

// ---------- ricostruzione ----------
export class Kernel {
  constructor() {
    this.cache = new Map(); // chiave -> { st, error }
    this.importCache = new Map();
  }

  async rebuild(doc, upto = null) {
    const { scope, errors: paramErrors } = evalParams(doc.params || []);
    const ctx = {
      doc,
      ev: (x) => evaluate(x ?? 0, scope),
      regionCache: new Map(),
      importCache: this.importCache,
    };
    let key = hash(JSON.stringify(scope));
    let st = emptyState();
    const errors = {};
    const keep = new Set();
    const feats = doc.features;
    const n = upto == null ? feats.length : Math.min(upto, feats.length);
    for (let i = 0; i < n; i++) {
      const f = feats[i];
      if (f.suppressed) continue;
      // lo schizzo dipende solo dalla geometria; le altre feature dalle geometrie degli schizzi che usano
      let dep = JSON.stringify(f);
      if (f.sketch) {
        const sk = feats.find((x) => x.id === f.sketch);
        if (sk) dep += JSON.stringify(sk.geo);
      }
      key = hash(key + '|' + dep);
      keep.add(key);
      const hit = this.cache.get(key);
      if (hit) {
        st = hit.st;
        if (hit.error) errors[f.id] = hit.error;
        continue;
      }
      const next = cloneState(st);
      let error = null;
      try {
        const fn = FEATURES[f.type];
        if (!fn) throw new Error(`Feature sconosciuta: ${f.type}`);
        await fn(next, f, ctx);
        st = next;
      } catch (e) {
        error = errMessage(e, f.type);
        // l'errore originale resta in console per la diagnosi
        try { console.warn(`[officina] ${f.type} ${f.id}:`, e && e.message ? e.message : e, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' / ') : ''); } catch { /* */ }
        errors[f.id] = error;
      }
      this.cache.set(key, { st, error });
    }
    // tiene la cache dell'ultima ricostruzione e di quella prima (anteprime avanti/indietro)
    this.prevKeep = this.lastKeep || new Set();
    this.lastKeep = keep;
    for (const k of this.cache.keys()) if (!keep.has(k) && !this.prevKeep.has(k)) this.cache.delete(k);
    return { st, errors, paramErrors, scope };
  }
}

export { infoOf, circleOf };
