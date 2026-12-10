// Dodicesima prova: STL pesante importato "intero" (Originale): si apre, si seleziona intero, si sposta, si esporta.
import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const root = resolve('.');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try { const data = await readFile(join(root, p)); res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' }); res.end(data); } catch { res.writeHead(404); res.end(); }
}).listen(8779);
await mkdir('out', { recursive: true });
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
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const step = async (name, fn) => { try { await fn(); console.log('ok', name); } catch (e) { console.log('FALLITO', name, e.message); await page.screenshot({ path: `out/fail12.png` }); throw e; } };
const S = (f, a) => page.evaluate(f, a);
const idle = (ms = 180000) => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: ms }).then(() => page.waitForTimeout(400));
const toasts = () => S(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
const center = () => S(() => { const { vp } = window.officina; const s = vp.project([0, 0, 0]); const r = vp.canvas.getBoundingClientRect(); return [s[0] + r.left, s[1] + r.top]; });

try {
  await page.goto('http://localhost:8779/');
  await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 90000 });
  await S(async () => { const o = window.officina; o.app.doc.features = []; await o.refresh(); });

  await step('STL da 80.000 triangoli importato "Originale"', async () => {
    await writeFile('out/sfera80k.stl', sphereStl(20, 200, 200));
    const fc = page.waitForEvent('filechooser');
    await S(() => document.querySelector('#toolbar button[title="Importa"]').click());
    await (await fc).setFiles('out/sfera80k.stl');
    await page.waitForSelector('#modal .lvl', { timeout: 60000 });
    await page.click('#modal [data-l="original"]');
    const t0 = Date.now();
    await page.click('#modal [data-go]');
    await idle();
    const r = await S(() => ({ bodies: window.officina.app.model.bodies.length, errors: window.officina.app.model.errors }));
    console.log('   ', JSON.stringify(r), 'in', Date.now() - t0, 'ms');
    if (r.bodies !== 1 || Object.keys(r.errors).length) throw new Error('import non riuscito');
    await S(() => window.officina.vp.fit(false));
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'out/120-stl-intero.png' });
  });

  await step('tocco sul corpo: selezionato intero con avviso', async () => {
    await page.mouse.click(...(await center()));
    await page.waitForTimeout(300);
    const r = await S(() => ({ sel: window.officina.app.selBody, toast: [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ') }));
    console.log('   ', JSON.stringify(r));
    if (!r.sel || !/corpo importato/.test(r.toast)) throw new Error('selezione intera mancante');
  });

  await step('Raccordo: il tocco spiega che si usa intero', async () => {
    await S(() => window.officina.openCommand('fillet'));
    await idle();
    await page.mouse.click(...(await center()));
    await page.waitForTimeout(300);
    const t = await toasts();
    if (!/si usa intero/.test(t)) throw new Error('avviso mancante: ' + t);
    await page.click('#panel [data-act="cancel"]');
    await idle();
  });

  await step('Sposta il corpo ed esporta 3MF', async () => {
    const id = await S(() => window.officina.app.model.bodies[0].id);
    const t0 = Date.now();
    await S((id) => window.officina.openCommand('move', null, { bodies: [id], dx: '30' }), id);
    await idle();
    await page.click('#panel [data-act="ok"]');
    await idle();
    const r = await S(() => ({ bodies: window.officina.app.model.bodies.length, errors: window.officina.app.model.errors }));
    console.log('   spostato:', JSON.stringify(r), Date.now() - t0, 'ms');
    if (Object.keys(r.errors).length) throw new Error('spostamento non riuscito');
    const n = await S(async () => (await window.officina.cad.call('export', { format: '3mf', ids: [] })).length);
    console.log('   3MF', n, 'byte');
    if (!(n > 1000)) throw new Error('export vuoto');
  });
} finally {
  console.log('--- errori ---');
  console.log(errors.join('\n') || '(nessuno)');
  await browser.close();
  server.close();
}
