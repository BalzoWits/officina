// Tredicesima prova: nello schizzo la rotella premuta sposta la vista, con qualunque strumento.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
const root = resolve('.');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
const server = http.createServer(async (req, res) => { let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html'; try { const d = await readFile(join(root, p)); res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' }); res.end(d); } catch { res.writeHead(404); res.end(); } }).listen(8781);
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto('http://localhost:8781/');
  await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 90000 });
  await page.evaluate(() => window.officina.startSketch({ std: 'XY' }));
  await page.waitForTimeout(300);
  for (const tool of ['Linea', 'Rettangolo', 'Seleziona', 'Quota']) {
    await page.locator(`#toolbar button[title="${tool}"]`).click();
    const box = await page.locator('.sketch-svg').boundingBox();
    const before = await page.evaluate(() => ({ ...window.officina.sketcher.view, n: window.officina.sketcher.sk.geo.length }));
    await page.mouse.move(box.x + 500, box.y + 300);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(box.x + 600, box.y + 360, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(100);
    const after = await page.evaluate(() => ({ ...window.officina.sketcher.view, n: window.officina.sketcher.sk.geo.length, state: window.officina.sketcher.state && window.officina.sketcher.state.kind }));
    const moved = Math.abs((after.cx - before.cx) * before.s + 100) < 1 && Math.abs((after.cy - before.cy) * before.s - 60) < 1;
    console.log(`${moved && after.n === before.n && !after.state ? 'ok' : 'FALLITO'} ${tool}: vista spostata ${moved}, elementi ${before.n}→${after.n}, stato ${after.state || 'nessuno'}`);
  }
} finally {
  console.log('errori:', errors.join(' | ') || '(nessuno)');
  await browser.close(); server.close();
}
