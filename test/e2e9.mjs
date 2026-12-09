// Nona prova: progetto nuovo da dentro uno schizzo, STL pesante da alleggerire, SVG importato dentro lo schizzo.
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
}).listen(8776);
await mkdir('out', { recursive: true });

// sfera STL binaria da ~80.000 triangoli (raggio 20 mm)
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
  return { buf, n: tris.length };
}

const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const step = async (name, fn) => { try { await fn(); console.log('ok', name); } catch (e) { console.log('FALLITO', name, e.message); await page.screenshot({ path: `out/fail9-${name}.png` }); throw e; } };
const S = (f, a) => page.evaluate(f, a);
const idle = () => page.waitForFunction(() => !document.body.classList.contains('busy'), null, { timeout: 120000 }).then(() => page.waitForTimeout(400));

try {
  await page.goto('http://localhost:8776/');
  await page.waitForFunction(() => document.querySelector('#loading').hidden, null, { timeout: 90000 });

  await step('progetto nuovo da dentro uno schizzo: si apre nel modello', async () => {
    await S(() => window.officina.startSketch({ std: 'XY' }));
    await page.waitForTimeout(300);
    await page.click('#btnProjects');
    await page.click('#modal [data-new]');
    await page.fill('#modal input.big', 'Nuovo pulito');
    await page.click('#modal [data-ok]');
    await page.waitForTimeout(1200);
    const r = await S(() => ({ mode: window.officina.app.mode, attivo: window.officina.sketcher.active, svg: getComputedStyle(document.querySelector('.sketch-svg')).display, welcome: !document.querySelector('#welcome').hidden }));
    console.log('   ', JSON.stringify(r));
    if (r.mode !== 'model' || r.attivo || r.svg !== 'none') throw new Error('lo schizzo è rimasto aperto');
  });

  await step('STL pesante: finestra, livello Leggero, import', async () => {
    const { buf, n } = sphereStl(20, 200, 200);
    await writeFile('out/sfera.stl', buf);
    console.log('   triangoli originali', n);
    const fc = page.waitForEvent('filechooser');
    await S(() => document.querySelector('#toolbar button[title="Importa"]').click());
    await (await fc).setFiles('out/sfera.stl');
    await page.waitForSelector('#modal .lvl', { timeout: 60000 });
    const lv = await S(() => [...document.querySelectorAll('#modal .lvl')].map((b) => b.innerText.replace(/\s+/g, ' ')));
    console.log('   livelli:', JSON.stringify(lv));
    await page.screenshot({ path: 'out/91-stl-pesante.png' });
    await page.click('#modal [data-l="light"]');
    const t0 = Date.now();
    await page.click('#modal [data-go]');
    await idle();
    const r = await S(() => ({ bodies: window.officina.app.model.bodies.length, errors: window.officina.app.model.errors, kb: Math.round(window.officina.app.doc.features.at(-1).data.length * 0.75 / 1024) }));
    console.log('   ', JSON.stringify(r), 'in', Date.now() - t0, 'ms');
    if (r.bodies !== 1 || Object.keys(r.errors).length) throw new Error('import non riuscito');
    await S(() => window.officina.vp.fit(false));
    await page.waitForTimeout(500);
    await page.screenshot({ path: 'out/92-stl-importato.png' });
  });

  await step('SVG dentro lo schizzo: larghezza 40 e posa con un tocco', async () => {
    await writeFile('out/stella.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20"><path d="M10 1 L12.5 7.5 L19 8 L14 12.5 L15.5 19 L10 15.5 L4.5 19 L6 12.5 L1 8 L7.5 7.5 Z"/><circle cx="10" cy="11" r="2"/></svg>');
    await S(() => window.officina.startSketch({ std: 'XY' }));
    await page.waitForTimeout(300);
    const before = await S(() => window.officina.sketcher.sk.geo.length);
    const fc = page.waitForEvent('filechooser');
    await page.locator('#toolbar button[title="Importa SVG"]').click();
    await (await fc).setFiles('out/stella.svg');
    await page.waitForSelector('#modal [data-w]');
    await page.fill('#modal [data-w]', '40');
    await page.click('#modal [data-go]');
    const box = await page.locator('.sketch-svg').boundingBox();
    const target = await S(() => { const s = window.officina.sketcher; const v = s.toS(30, 20); return v; });
    await page.mouse.move(box.x + target[0] - 40, box.y + target[1] + 30);
    await page.mouse.move(box.x + target[0], box.y + target[1], { steps: 5 });
    await page.screenshot({ path: 'out/93-svg-posa.png' });
    await page.mouse.click(box.x + target[0], box.y + target[1]);
    await page.waitForTimeout(300);
    const r = await S(() => {
      const s = window.officina.sketcher;
      const pts = s.sk.geo.filter((g) => g.type === 'point' && !g.ref);
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return { n: s.sk.geo.length, tool: s.tool, w: Math.max(...xs) - Math.min(...xs), cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, regions: (s.regions || []).length };
    });
    console.log('   ', JSON.stringify(r), 'prima', before);
    if (r.n <= before || Math.abs(r.w - 40) > 0.5 || Math.abs(r.cx - 30) > 1.5 || Math.abs(r.cy - 20) > 1.5) throw new Error('forma non posata dove atteso');
    await page.screenshot({ path: 'out/94-svg-nello-schizzo.png' });
  });
} finally {
  console.log('--- errori ---');
  console.log(errors.join('\n') || '(nessuno)');
  await browser.close();
  server.close();
}
