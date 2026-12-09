// Decima prova: operazione iniziale di Estrudi (come Fusion) e corpi nascosti coinvolti dal comando.
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve('.');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try { const data = await readFile(join(root, p)); res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' }); res.end(data); } catch { res.writeHead(404); res.end(); }
}).listen(8777);
await mkdir('out', { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const step = async (name, fn) => { try { await fn(); console.log('ok', name); } catch (e) { console.log('FALLITO', name, e.message); await page.screenshot({ path: `out/fail10-${name}.png` }); throw e; } };
const S = (f, a) => page.evaluate(f, a);
const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 60000 }).then(() => page.waitForTimeout(400));
const REF = [{ id: 'O', type: 'point', x: 0, y: 0, fixed: true, ref: true }, { id: 'X1', type: 'point', x: 1, y: 0, fixed: true, ref: true }, { id: 'Y1', type: 'point', x: 0, y: 1, fixed: true, ref: true },
  { id: 'AX', type: 'line', p1_id: 'O', p2_id: 'X1', ref: true }, { id: 'AY', type: 'line', p1_id: 'O', p2_id: 'Y1', ref: true }];
const rect = (k, x0, y0, x1, y1) => [{ id: k + 'a', type: 'point', x: x0, y: y0 }, { id: k + 'b', type: 'point', x: x1, y: y0 }, { id: k + 'c', type: 'point', x: x1, y: y1 }, { id: k + 'd', type: 'point', x: x0, y: y1 },
  { id: k + '1', type: 'line', p1_id: k + 'a', p2_id: k + 'b' }, { id: k + '2', type: 'line', p1_id: k + 'b', p2_id: k + 'c' }, { id: k + '3', type: 'line', p1_id: k + 'c', p2_id: k + 'd' }, { id: k + '4', type: 'line', p1_id: k + 'd', p2_id: k + 'a' }];

try {
  await page.goto('http://localhost:8777/');
  await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 90000 });

  await step('corpo nascosto + schizzo su YZ: parte da Nuovo corpo e si vede', async () => {
    await S(async ({ REF, a, b }) => {
      const o = window.officina;
      o.app.doc.features = [
        { id: 's0', type: 'sketch', name: 'Base', plane: { std: 'XY' }, cons: [], geo: [...REF, ...a] },
        { id: 'e0', type: 'extrude', name: 'Anello', sketch: 's0', regions: [{ key: 'k1,k2,k3,k4', seed: [5, 5] }], dist: '10', op: 'new' },
        { id: 's1', type: 'sketch', name: 'Schizzo YZ', plane: { std: 'YZ' }, cons: [], geo: [...REF, ...b] },
      ];
      o.app.doc.ui.hidden = { e0: true };
      await o.refresh();
    }, { REF, a: rect('k', 0, 0, 20, 20), b: rect('q', 40, 0, 60, 30) });
    await idle();
    await S(() => window.officina.openCommand('extrude'));
    await idle();
    const r = await S(() => ({ op: window.officina.app.cmd.draft.op, regions: window.officina.app.cmd.draft.regions.length, visibili: [...window.officina.vp.bodies.values()].filter((b) => b.visible).map((b) => b.id) }));
    console.log('   ', JSON.stringify(r));
    if (r.op !== 'new' || !r.visibili.length) throw new Error('estrusione non visibile');
    await page.screenshot({ path: 'out/100-nuovo-corpo.png' });
  });

  await step('a mano su Unisci: corpo nascosto in trasparenza con avviso', async () => {
    await page.click('#panel [data-seg="op"][data-v="join"]');
    await idle();
    const r = await S(() => ({ op: window.officina.app.cmd.draft.op, ghost: [...window.officina.vp.bodies.values()].filter((b) => b.visible && b.mesh.material.transparent).map((b) => b.id), avviso: document.querySelector('#panel .warnbox')?.textContent || null }));
    console.log('   ', JSON.stringify(r));
    if (r.op !== 'join' || !r.ghost.includes('e0') || !r.avviso) throw new Error('corpo nascosto non mostrato');
    await page.screenshot({ path: 'out/101-nascosto-trasparenza.png' });
    await page.click('#panel [data-act="ok"]');
    await idle();
    const after = await S(() => [...window.officina.vp.bodies.values()].filter((b) => b.visible).map((b) => b.id));
    console.log('   visibili dopo OK:', JSON.stringify(after));
    if (after.includes('e0')) throw new Error('il corpo doveva tornare nascosto');
  });

  await step('schizzo su una faccia: parte da Unisci', async () => {
    await S(async () => {
      const o = window.officina;
      o.app.doc.ui.hidden = {};
      await o.refresh();
      o.app.doc.features.push({ id: 's2', type: 'sketch', name: 'Sopra', plane: { face: { body: 'e0', p: [10, 10, 10], n: [0, 0, 1], t: 'PLANE' } }, cons: [], geo: [
        { id: 'O', type: 'point', x: 0, y: 0, fixed: true, ref: true }, { id: 'X1', type: 'point', x: 1, y: 0, fixed: true, ref: true }, { id: 'Y1', type: 'point', x: 0, y: 1, fixed: true, ref: true },
        { id: 'AX', type: 'line', p1_id: 'O', p2_id: 'X1', ref: true }, { id: 'AY', type: 'line', p1_id: 'O', p2_id: 'Y1', ref: true },
        { id: 'c', type: 'point', x: 10, y: 10 }, { id: 'k', type: 'circle', c_id: 'c', radius: 4 }] });
      await o.refresh();
      o.openCommand('extrude');
    });
    await idle();
    const op = await S(() => window.officina.app.cmd.draft.op);
    console.log('   operazione:', op);
    if (op !== 'join') throw new Error('atteso Unisci');
  });
} finally {
  console.log('--- errori ---');
  console.log(errors.join('\n') || '(nessuno)');
  await browser.close();
  server.close();
}
