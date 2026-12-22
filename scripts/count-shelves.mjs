// Counts the different products standing on the shelves of the pharmacy and of its trial, by opening the built pages
// in a headless browser and reading the count the page itself keeps. Usage: node scripts/count-shelves.mjs <site dir> [base url]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, devices } from 'playwright';

const dir = path.resolve(process.argv[2] || 'site');
const TYPES = {'.html':'text/html; charset=utf-8', '.js':'text/javascript', '.json':'application/json', '.webp':'image/webp', '.png':'image/png', '.jpg':'image/jpeg', '.css':'text/css', '.wasm':'application/wasm', '.basis':'application/octet-stream', '.woff2':'font/woff2'};
let base = process.argv[3], server = null;
if (!base){
  server = http.createServer((req, res) => {
    let f = path.join(dir, decodeURIComponent(req.url.split('?')[0])); if (!f.startsWith(dir)){ res.writeHead(403); return res.end(); }
    if (f.endsWith(path.sep) || f === dir) f = path.join(f, 'index.html');
    fs.readFile(f, (e, b) => { if (e){ res.writeHead(404); return res.end(); } res.writeHead(200, {'content-type': TYPES[path.extname(f)] || 'application/octet-stream'}); res.end(b); });
  });
  await new Promise(r => server.listen(8123, '127.0.0.1', r)); base = 'http://localhost:8123/index.html';
}
const b = await chromium.launch({args:['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
let bad = 0;
for (const [name, q] of [['pharmacy', ''], ['trial', '?game=1']]){
  const p = await b.newPage({viewport:{width:800, height:500}});
  try {
    await p.goto(base + q, {waitUntil:'load'});
    await p.waitForFunction(() => document.querySelector('#loading') && document.querySelector('#loading').classList.contains('done') && window.__ib3d, null, {timeout:240000});
    await p.waitForTimeout(3000);
    const r = await p.evaluate(() => ({placed:window.__ib3d.placed, products:window.__ib3d.products, st:window.__pgStats || null}));
    if (name === 'pharmacy'){   // which of the store's products found no room on a shelf (they are still found by the search)
      const L = await p.evaluate(() => window.__ib3d.stock ? window.__ib3d.stock() : []), left = L.filter(x => !x[0]), cnt = (arr, i) => { const m = {}; arr.forEach(x => { m[x[i]] = (m[x[i]] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
      console.log('STOCK in the departments:', L.length, '| on a shelf:', L.length - left.length, '| no room:', left.length);
      console.log('STOCK no room by department:', JSON.stringify(cnt(left, 1)));
      console.log('STOCK no room by brand (top 40):', JSON.stringify(cnt(left, 2).slice(0, 40)));
      for (const x of L) if (/دوف|dove/i.test(x[2] + ' ' + x[3])) console.log('DOVE', x[0] ? 'shelf' : 'NOROOM', x[1], x[4], x[3]);
      for (const x of left) console.log('NOROOM', x[1], '|', x[2], '|', x[4], '|', x[3]);
    }
    console.log('SHELVES', name, 'products on the shelves:', r.placed, '| products in the data:', r.products, '| planogram:', JSON.stringify(r.st && {fixtures:r.st.fixtures, listed:r.st.listed, extra:r.st.extra, unplaced:r.st.unplaced, screens:r.st.screens, endcaps:r.st.endcaps, byZone:r.st.byZone}));
    // the department's own products that found no shelf of their kind (they stay off the shelves instead of joining another kind's)
    if (r.st && r.st.leftOwn) r.st.leftOwn.forEach(l => l.forEach(x => console.log('OFFSHELF', name, x)));
  } catch(e){ bad++; console.log('SHELVES', name, 'could not be counted:', String(e).slice(0, 200)); }
  await p.close();
}
// what an iPhone is asked to hold in memory: Safari reloads a tab that takes too much (the texture list, heaviest first)
for (const [name, q] of [['pharmacy', ''], ['trial', '?game=1']]){
  const ctx = await b.newContext({...devices['iPhone 13']}); const p = await ctx.newPage();
  try {
    await ctx.addInitScript(() => { try { localStorage.setItem('ib3d-tour', '1'); } catch(e){} });
    await p.goto(base + q, {waitUntil:'load'});
    await p.waitForFunction(() => document.querySelector('#loading') && document.querySelector('#loading').classList.contains('done') && window.__ib3d, null, {timeout:240000});
    await p.waitForTimeout(45000);
    const m = await p.evaluate(() => window.__ib3d.mem ? window.__ib3d.mem() : null);
    console.log('IPHONE', name, JSON.stringify(m));
  } catch(e){ console.log('IPHONE', name, 'could not be measured:', String(e).slice(0, 200)); }
  await ctx.close();
}
await b.close(); if (server) server.close();
process.exit(bad ? 1 : 0);
