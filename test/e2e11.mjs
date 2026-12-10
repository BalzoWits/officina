// Undicesima prova: avvio con un progetto lento da ricostruire. La schermata di caricamento non deve bloccare,
// "Interrompi" deve fermare la ricostruzione, ?vuoto deve aprire senza l'ultimo progetto.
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
}).listen(8778);
await mkdir('out', { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const step = async (name, fn) => { try { await fn(); console.log('ok', name); } catch (e) { console.log('FALLITO', name, e.message); await page.screenshot({ path: `out/fail11-${name}.png` }); throw e; } };

// sfera STL pesante (80.000 triangoli) come base64
function sphereStl(r, segU, segV) {
  const tris = [];
  const P = (u, v) => [r * Math.sin(v) * Math.cos(u), r * Math.sin(v) * Math.sin(u), r * Math.cos(v)];
  for (let i = 0; i < segU; i++) for (let j = 0; j < segV; j++) {
    const u0 = (i / segU) * 2 * Math.PI, u1 = ((i + 1) / segU) * 2 * Math.PI, v0 = (j / segV) * Math.PI, v1 = ((j + 1) / segV) * Math.PI;
    const a = P(u0, v0), b = P(u1, v0), c = P(u1, v1), d = P(u0, v1);
    if (j > 0) tris.push([a, c, b]);
    if (j < segV - 1) tris.push([a, d, c]);
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => { let o = 84 + k * 50 + 12; for (const p of t) for (const x of p) { buf.writeFloatLE(x, o); o += 4; } });
  return buf.toString('base64');
}

try {
  await step('preparo un ultimo progetto lento', async () => {
    await page.goto('http://localhost:8778/');
    await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 90000 });
    await page.evaluate(async (data) => {
      const { store } = window.officina;
      const doc = store.newDoc('Pesante');
      doc.features.push({ id: 'imp', type: 'import', name: 'sfera.stl', format: 'stl', fname: 'sfera.stl', data, hash: 'h1' });
      await store.saveProject({ id: 'pesante', name: 'Pesante', doc, rev: 0, dirty: false });
      store.setLastProjectId('pesante');
    }, sphereStl(20, 200, 200));
  });

  await step('ricarico: la schermata di caricamento sparisce subito', async () => {
    const t0 = Date.now();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 30000 });
    const ms = Date.now() - t0;
    const nome = await page.evaluate(() => window.officina.app.project.name);
    console.log('   app usabile dopo', ms, 'ms, progetto', nome);
    if (nome !== 'Pesante') throw new Error('progetto sbagliato');
  });

  await step('dopo qualche secondo compare "Interrompi" e funziona', async () => {
    await page.waitForSelector('#slow:not([hidden])', { timeout: 15000 });
    await page.screenshot({ path: 'out/110-ricostruzione-lunga.png' });
    await page.click('#slow [data-stop]');
    await page.waitForFunction(() => document.querySelector('#loading').hidden && document.querySelector('#slow').hidden && window.officina.app.model, null, { timeout: 30000 });
    const r = await page.evaluate(() => ({ mode: window.officina.app.mode, corpi: window.officina.app.model.bodies.length, occupato: document.body.classList.contains('busy') }));
    console.log('   ', JSON.stringify(r));
    // il motore riavviato risponde: un progetto nuovo si costruisce
    await page.evaluate(async () => { const o = window.officina; await o.openProject({ id: 'nuovo', name: 'Leggero', doc: o.store.newDoc('Leggero'), dirty: true }); });
    await page.waitForTimeout(800);
    const ok = await page.evaluate(() => window.officina.app.project.name === 'Leggero' && !document.body.classList.contains('busy'));
    if (!ok) throw new Error('il motore non risponde dopo l\'interruzione');
    await page.screenshot({ path: 'out/111-dopo-interruzione.png' });
  });

  await step('?vuoto non riapre l\'ultimo progetto', async () => {
    await page.evaluate(() => window.officina.store.setLastProjectId('pesante'));
    await page.goto('http://localhost:8778/?vuoto');
    await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => ({ nome: window.officina.app.project.name, occupato: document.body.classList.contains('busy') }));
    console.log('   ', JSON.stringify(r));
    if (r.nome === 'Pesante') throw new Error('ha riaperto il progetto pesante');
  });
} finally {
  console.log('--- errori ---');
  console.log(errors.join('\n') || '(nessuno)');
  await browser.close();
  server.close();
}
