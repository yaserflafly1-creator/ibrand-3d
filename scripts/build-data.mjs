// Builds the 3D pharmacy data from iBrand's public Salla storefront API.
//  • every in-stock product of the store goes on a shelf (deduplicated into one main section each)
//  • prescription-only medicines (Rx) are never shown anywhere
//  • product photos are cut out of their white background, cached between runs, and packed into
//    texture pages (16×16 tiles) that the page loads lazily as the visitor walks near them
// Output: site/data/products.json, site/atlas/*.webp, site/assets/logo.png
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import sharp from 'sharp';

const STORE_ID = '1972477543';
const API = 'https://api.salla.dev/store/v1';
const OUT = process.env.OUT || 'site';
const CACHE = '.cache/tiles8';

// GPU-compressed atlas pages (.basis, ETC1S + mipmaps): same download size as webp,
// ~4x less GPU memory and no decode jank — set BASISU to the encoder binary to enable
const BCACHE = '.cache/basis6';
const BASISU = process.env.BASISU || '';
const bStats = { cached: 0, made: 0, failed: 0 };
async function toBasis(pngBuf, outPath){
  if (!BASISU) return false;
  const h = crypto.createHash('sha1').update(pngBuf).digest('hex').slice(0, 20);
  const c = `${BCACHE}/${h}.basis`;
  try{ await fs.copyFile(c, outPath); bStats.cached++; return true; }catch(e){}
  const tmp = `${BCACHE}/t-${h}.png`;
  try{
    await fs.writeFile(tmp, pngBuf);
    await new Promise((res, rej) => execFile(BASISU, ['-q', '230', '-mipmap', '-y_flip', tmp, '-output_file', c], { timeout: 600000 }, e => e ? rej(e) : res()));
    await fs.copyFile(c, outPath); bStats.made++; return true;
  }catch(e){ bStats.failed++; return false; }
  finally{ fs.unlink(tmp).catch(() => {}); }
}
// the store's pink "no photo yet" camera card, by content hash (sha1 of the file, first 16 hex)
const PLACEHOLDER_SIGS = new Set(['4925ec783dc091ec', '8ea18a9f292bfaf6', 'b4b139852ebc0ad5']);
const PLACEHOLDER_REFS = [
  'https://cdn.salla.sa/yKErG/2yhDRHn3ckxwcuCJHQ6MMdbcF2J2rsXXRdqNXwWV.jpg',
  'https://cdn.salla.sa/yKErG/Kna0U1d1PpXkkQXuRprsfKH6FfjVpUQAzE0RK4jt.jpg',
  'https://cdn.salla.sa/yKErG/WloNpmAeocCofUpIVdKFEsAelcU3FuxrGpyM8tev.jpg',
  'https://cdn.salla.sa/yKErG/WntfW7079ljQkWCWqHY8ZGpu4ydKsU7vXY7ShCYJ.jpg',
  'https://cdn.salla.sa/yKErG/dfGGyay6RVx5j0fTSNFONyFVzgx1YXrcubBzjLMS.jpg',
  'https://cdn.salla.sa/yKErG/qncTARQ1yVcArz7QnoZqDnj6pJh349NhA28h7L8d.jpg',
  'https://cdn.salla.sa/yKErG/DQJxfNTStMVIGuLzSm4yMNxX7DLC1ORh4AeOl5sm.jpg',
  'https://cdn.salla.sa/yKErG/SMgzimibyYY524qLIh6EJGCz6vvyMJlOMXTX6lQb.jpg',
  'https://cdn.salla.sa/yKErG/T4JKe3Gt1TAmlSaCeLwgfl9DSltuBJvUpsu7YH6d.jpg',
  'https://cdn.salla.sa/yKErG/qcAvBCkUX0KcKE7ipxffheLnACqPwfV1LAtvacea.jpg',
  'https://cdn.salla.sa/yKErG/3V01ZVsXRg8W9OdwEcyjrwWqg6n7stSOssbEobMh.jpg',
  'https://cdn.salla.sa/yKErG/ip8sI1tkEfyOD5UdcOEAWfwA2nJg1uvYTXQELFN7.jpg',
];
// 256-bit perceptual hash (dHash): robust to re-encoding
async function dHash(buf){
  const g = await sharp(buf).flatten({ background: '#ffffff' }).grayscale().resize(17, 16, { fit: 'fill' }).raw().toBuffer();
  let hex = '';
  for (let r = 0; r < 16; r++) for (let c = 0; c < 16; c += 4){
    let n = 0;
    for (let k = 0; k < 4; k++) n = n * 2 + (g[r*17 + c + k] > g[r*17 + c + k + 1] ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
}
const POP = Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
const hamming = (a, b) => { if (!a || !b || a.length !== b.length) return 999; let d = 0; for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)]; return d; };
const TILE = 128, TPX = 512, PC = 16, PR = 16, PER_PAGE = PC * PR, HQ = 2, HC = PC / 2;   // 2048² page (+1024² phone page); HD pieces = 2 rows × half width at 512 px (4096×1024)
const PROMO_MAX = 240;

// Main sections: each product lands in the FIRST one it belongs to (no duplicates on the shelves)
const MAIN = [
  { key:'meds',    cats:[525290526, 988973592, 1242734243] },   // OTC, children's medicines, women's creams only
  { key:'baby',    cats:[745675715] },
  { key:'vit',     cats:[884496587] },
  { key:'skin',    cats:[26418371] },
  { key:'hair',    cats:[2050932461] },
  { key:'makeup',  cats:[539644644] },
  { key:'daily',   cats:[527058090] },
  { key:'devices', cats:[1237042837] },
  { key:'pets',    cats:[155896758] },
];
// Promotion fixtures: a subset that may repeat products already on the main shelves
const PROMO = [
  { key:'offers', cats:[875118918] }, { key:'milk', cats:[725967892] }, { key:'excl', cats:[155323060] },
  { key:'trend',  cats:[878276543] }, { key:'import', cats:[270592768] },
];
// Never shown: prescription medicines and borderline women's medicines (hormones, pregnancy, period)
const RX_CATS = [1762945823, 2016706466, 1552036256, 779047073];
const BEST = ['1012406569','396663321','278321967','698566588','2009074357','1659003050','789878611','2075898590','370092566','692610913','1796046235'];
const QUICK = /مناديل|منديل|معطر|كلينكس|فاين|معقم|كمام|علك|نعناع|مرطب شفاه|ليب|زبدة الكاكاو|مزيل عرق|بخاخ فم|لصقات|بلاستر|قطن/;

const headers = { 'Store-Identifier': STORE_ID, 'Accept-Language': 'ar', 'Accept': 'application/json', 'User-Agent': 'ibrand-3d-pharmacy/2.0' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => typeof v === 'number' ? v : (v && typeof v.amount === 'number' ? v.amount : null);
const priceOf = p => { const sale = num(p.sale_price), base = num(p.price); const v = p.is_on_sale && sale > 0 ? sale : base; return v > 0 ? v : null; };
let skippedUnavail = 0;
const inStock = p => {
  const ok = (p.status ? p.status === 'sale' : true)         // hidden / sale-ended statuses are out
    && p.is_hidden !== true && p.is_published !== false
    && p.is_available !== false && p.is_out_of_stock !== true
    && !(typeof p.quantity === 'number' && p.quantity <= 0 && !p.unlimited_quantity);
  if (!ok) skippedUnavail++;
  return ok;
};
const short = (u, pre) => (u || '').startsWith(pre) ? u.slice(pre.length) : (u || '');

async function getJSON(url, tries = 6){
  for (let i = 0; i < tries; i++){
    try {
      const r = await fetch(url, { headers });
      if (r.ok) return await r.json();
      if (r.status === 429) { await sleep(3000 * (i + 1)); continue; }
      console.warn('HTTP', r.status, url.slice(0, 120));
    } catch (e){ console.warn('fetch error', e.message); }
    await sleep(800 * (i + 1));
  }
  return null;
}

// all in-stock products of one listing (category, selected ids, or the whole store)
// Listings are read a few at a time (see prefetch) and remembered, so the hourly refresh spends minutes, not half an hour, asking the store.
const listMemo = new Map();
let listBroken = 0;
function listAll(query, cap = Infinity){
  const k = query + '|' + cap;
  if (!listMemo.has(k)) listMemo.set(k, listAll0(query, cap));
  return listMemo.get(k);
}
const prefetch = (queries, n = 3) => pool(queries, n, q => listAll(q));
async function listAll0(query, cap = Infinity){
  let url = `${API}/products?${query}`;
  const out = [];
  for (let page = 0; url && out.length < cap && page < 3000; page++){
    const j = await getJSON(url);
    if (!j){ listBroken++; console.warn('listing cut short:', query.slice(0, 80)); break; }
    for (const p of j.data || []) out.push(p);
    url = j.cursor && j.cursor.next;
    await sleep(110);
  }
  return out;
}
// a name that says makeup, for products filed outside the makeup category (removers and baby powder are not makeup)
const MK_RX = /(^|\s)(روج|أحمر شفاه|احمر شفاه|ملمع شفاه|ملمع شفايف|قلم شفاه|فاونديشن|فاونديشين|كريم أساس|كريم اساس|ماسكارا|مسكرة|آيلاينر|ايلاينر|محدد عيون|ظلال عيون|ظل عيون|بلاشر|بلشر|كونسيلر|كونسيلار|خافي عيوب|هايلايتر|برونزر|برايمر|بودرة وجه|بودرة مضغوطة|باليت)(\s|$)/;
const mkName = p => { const n = String(p.name || ''); return MK_RX.test(n) && !/مزيل|غسول|منظف|اطفال|أطفال|بيبي/.test(n); };
const catQuery = id => `source=categories&source_value[]=${id}&per_page=50`;

// Pictures just published from the editor: the store's listings (cached on its side) can keep the old picture for a while,
// so the control panel's backend notes the new address and the build uses it until the listings catch up.
const PHOTOFIX = {}; let photoFixed = 0;
async function loadPhotoFix(){
  try { const cfg = JSON.parse(await fs.readFile('static/config.json', 'utf8')), api = String(cfg.api || '').replace(/\/+$/, ''); if (!/^https:\/\//.test(api)) return;
    const r = await fetch(api + '/public/photos', { signal: AbortSignal.timeout(8000) }); if (!r.ok) return;
    const m = await r.json(); for (const [id, u] of Object.entries(m || {})) if (/^https:\/\/cdn\.salla\.sa\//.test(String(u))) PHOTOFIX[String(id)] = String(u);
    console.log('PHOTO NOTES from the editor:', Object.keys(PHOTOFIX).length);
  } catch (e){ console.warn('photo notes not read:', e.message); }
}
// barcodes (the store's SKU), for the editor only: kept in their own small file so shoppers do not download them
const SKU = {};
function toItem(p){
  { const sk = p.sku || p.gtin; if (sk && p.id) SKU[String(p.id)] = String(sk).trim(); }
  return {
    id: String(p.id), name: p.name, url: short(p.url, 'https://ibrand.com.sa/ar/'),
    img: short(fixedImg(p), 'https://cdn.salla.sa/yKErG/'),
    brand: (p.brand && p.brand.name || '').trim(), brandId: p.brand && p.brand.id ? String(p.brand.id) : '',
    price: priceOf(p), regular: num(p.regular_price) || num(p.price) || null, onSale: !!p.is_on_sale,
    sold: num(p.sold_quantity) || 0,
  };
}
function fixedImg(p){ const u = p.image && p.image.url, f = PHOTOFIX[String(p.id)]; if (f && f !== u){ photoFixed++; return f; } return u; }
const fullImg = s => s.startsWith('http') ? s : 'https://cdn.salla.sa/yKErG/' + s;

// ---------- image cut-out (cached by image URL) ----------
function cutout(data, w, h, thr = 247){
  const near = i => data[i] >= thr && data[i+1] >= thr && data[i+2] >= thr;
  const mark = new Uint8Array(w * h), stack = [];
  for (let x = 0; x < w; x++){ stack.push(x, (h-1)*w + x); }
  for (let y = 0; y < h; y++){ stack.push(y*w, y*w + w - 1); }
  while (stack.length){
    const p = stack.pop();
    if (mark[p] || !near(p*4)) continue;
    mark[p] = 1;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) stack.push(p-1); if (x < w-1) stack.push(p+1);
    if (y > 0) stack.push(p-w); if (y < h-1) stack.push(p+w);
  }
  let minX = w, minY = h, maxX = -1, maxY = -1, kept = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    const p = y*w + x;
    if (mark[p]) { data[p*4+3] = 0; continue; }
    const edge = (x>0 && mark[p-1]) || (x<w-1 && mark[p+1]) || (y>0 && mark[p-w]) || (y<h-1 && mark[p+w]);
    if (edge) data[p*4+3] = 150;
    kept++; if (x<minX) minX=x; if (x>maxX) maxX=x; if (y<minY) minY=y; if (y>maxY) maxY=y;
  }
  return { kept: kept / (w*h), box: maxX < 0 ? null : { left:minX, top:minY, width:maxX-minX+1, height:maxY-minY+1 } };
}

// Photos the plain cut-out cannot handle (white packs on white, ad-style backgrounds) get a second chance from an AI background cut.
// The cut itself runs in a separate job (scripts/ai-cut.mjs writes .cache/aicut/<hash>.webp); here it is only checked and used.
const AIC = '.cache/aicut', aiTodo = new Map(), aiStats = { used: 0, rejected: 0, waiting: 0 };
const exists = f => fs.access(f).then(() => true, () => false);
async function fromAI(h, imgUrl, base){
  const f = `${AIC}/${h}.webp`;
  if (!(await exists(f))){ if (!(await exists(`${AIC}/${h}.bad`))){ aiTodo.set(h, imgUrl); aiStats.waiting++; return null; } return { no: true }; }
  try {
    const S = 600, { data, info } = await sharp(f).resize(S, S, { fit: 'contain', background: { r:0, g:0, b:0, alpha:0 } }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let solid = 0, soft = 0, l = S, r = -1, t = S, b = -1;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++){ const i = (y * S + x) * 4 + 3, a = data[i];
      if (a > 200) solid++; else if (a > 40) soft++;
      if (a >= 128){ data[i] = 255; if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; } else data[i] = 0; }
    // a good cut is mostly solid: faded or half-erased results (a photo of an eye, a white jar the model ate into) are refused
    if (solid < S * S * .03 || soft > (solid + soft) * .22 || r < 0){ aiStats.rejected++; return { no: true }; }
    const box = { left: l, top: t, width: r - l + 1, height: b - t + 1 }, band = Math.max(2, Math.round(Math.min(box.width, box.height) * .08));
    let op = 0, er = 0, eg = 0, eb = 0, en = 0;
    for (let y = t; y <= b; y++) for (let x = l; x <= r; x++){ const i = (y * S + x) * 4; if (!data[i+3]) continue; op++;
      if (x - l < band || r - x < band || y - t < band || b - y < band){ er += data[i]; eg += data[i+1]; eb += data[i+2]; en++; } }
    const hex = v => Math.round(v).toString(16).padStart(2, '0');
    const png = await sharp(data, { raw: info }).extract(box).resize(TPX, TPX, { fit: 'contain', background: { r:0, g:0, b:0, alpha:0 } }).png().toBuffer();
    aiStats.used++;
    return { png, meta: { ...base, aspect: +(box.width / box.height).toFixed(3), card: false, rect: +(op / (box.width * box.height)).toFixed(2), c: en ? '#' + hex(er/en) + hex(eg/en) + hex(eb/en) : '#dddddd', ai: 1 } };
  } catch (e){ aiStats.rejected++; return { no: true }; }
}
async function makeTile(imgUrl, h){
  const r = await fetch(imgUrl, { headers: { 'User-Agent': headers['User-Agent'] } });
  if (!r.ok) throw new Error('img ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  const S = 600;
  const { data: data0, info } = await sharp(buf).rotate().flatten({ background: '#ffffff' }).resize(S, S, { fit: 'contain', background: '#ffffff' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let data = Buffer.from(data0);
  let res = cutout(data, info.width, info.height, 247);
  if (!res.box || res.kept > 0.97){
    const d2 = Buffer.from(data0), r2 = cutout(d2, info.width, info.height, 239);
    if (r2.box && r2.kept >= 0.04 && r2.kept <= 0.97){ data = d2; res = r2; }
  }
  const sig = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
  const psig = crypto.createHash('sha1').update(data0).digest('hex').slice(0, 16);
  const ah = await dHash(buf);
  // how pink is what survived the cut-out? (identifies the store's "no photo" pink camera card)
  let pkN = 0, pkP = 0;
  for (let i = 3; i < data.length; i += 4){
    if (!data[i]) continue; pkN++;
    const r = data[i-3], g = data[i-2], bl = data[i-1];
    if (r > 180 && r - g > 45 && bl >= g - 15) pkP++;
  }
  const pk = pkN ? +(pkP / pkN).toFixed(2) : 0;
  const asCard = async () => {
    const ai = h ? await fromAI(h, imgUrl, { sig, pk, psig, ah }) : null;
    if (ai && ai.png) return ai;
    const png = await sharp(buf).rotate().flatten({ background:'#ffffff' }).resize(TPX, TPX, { fit:'cover' }).png().toBuffer();
    return { png, meta: { aspect: 1, card: true, rect: 1, c: '#eeeeee', sig, pk, psig, ah, ...(ai && ai.no ? { aiNo: 1 } : {}) } };
  };
  if (!res.box || res.kept < 0.04 || res.kept > 0.97) return asCard();
  // the flood leaked into the product itself (white bottles, cream tubs): keep the photo on a card instead
  { const b = res.box, cx0 = b.left + (b.width*.3|0), cx1 = b.left + (b.width*.7|0), cy0 = b.top + (b.height*.3|0), cy1 = b.top + (b.height*.7|0);
    let tot = 0, hole = 0;
    for (let y = cy0; y < cy1; y += 2) for (let x = cx0; x < cx1; x += 2){ tot++; if (data[(y*info.width + x)*4 + 3] === 0) hole++; }
    if (tot && hole / tot > 0.12) return asCard(); }
  // bites eaten into the product from its sides/top (white boxes on white background):
  // inside each row, holes between the leftmost and rightmost kept pixels mean the flood ate into the body
  { const b = res.box; let span = 0, hole = 0;
    for (let y = b.top; y < b.top + b.height; y += 2){
      let x0 = -1, x1 = -1;
      for (let x = b.left; x < b.left + b.width; x++){ if (data[(y*info.width + x)*4 + 3]){ if (x0 < 0) x0 = x; x1 = x; } }
      if (x0 < 0) continue;
      for (let x = x0; x <= x1; x += 2){ span++; if (!data[(y*info.width + x)*4 + 3]) hole++; }
    }
    if (span && hole / span > 0.08){ tileStats.bitten = (tileStats.bitten || 0) + 1; return asCard(); } }
  // white/transparent products (white tubes, clear serum bottles) survive the cut-out intact but
  // dissolve visually against the white shelves: show those as framed photo cards instead
  { let op = 0, wh = 0;
    for (let i = 3; i < data.length; i += 8){
      if (!data[i]) continue; op++;
      if (data[i-3] >= 233 && data[i-2] >= 233 && data[i-1] >= 233) wh++;
    }
    if (op > 40 && wh / op > 0.62){ tileStats.white = (tileStats.white || 0) + 1; return asCard(); } }
  const b = res.box, aspect = b.width / b.height;
  let opaque = 0, er = 0, eg = 0, eb = 0, en = 0;
  const band = Math.max(2, Math.round(Math.min(b.width, b.height) * .08));
  for (let y = b.top; y < b.top + b.height; y++) for (let x = b.left; x < b.left + b.width; x++){
    const i = (y * info.width + x) * 4; if (data[i+3] === 0) continue; opaque++;
    if (x - b.left < band || b.left + b.width - x <= band || y - b.top < band || b.top + b.height - y <= band){ er += data[i]; eg += data[i+1]; eb += data[i+2]; en++; }
  }
  const hex = v => Math.round(v).toString(16).padStart(2, '0');
  const png = await sharp(data, { raw: info }).extract(b).resize(TPX, TPX, { fit: 'contain', background: { r:0, g:0, b:0, alpha:0 } }).png().toBuffer();
  return { png, meta: { aspect: +aspect.toFixed(3), card: false, rect: +(opaque / (b.width*b.height)).toFixed(2), c: en ? '#' + hex(er/en) + hex(eg/en) + hex(eb/en) : '#dddddd', sig, pk, psig, ah } };
}

// The pack's outline, for giving bottles, tubes and jars their rounded body in the pharmacy:
// at 9 heights from top to bottom, where the pack starts and ends across its own width (two hex digits each, 00 = left edge, ff = right edge).
async function profileOf(png, aspect){
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, cw = aspect <= 1 ? W * aspect : W, ch = aspect <= 1 ? H : H / aspect, x0 = (W - cw) / 2, y0 = (H - ch) / 2;
  let out = '';
  for (let k = 0; k < 9; k++){
    const yc = y0 + (.03 + .94 * k / 8) * ch; let l = W, r = -1;
    for (let y = Math.max(0, Math.round(yc - ch * .025)); y <= Math.min(H - 1, Math.round(yc + ch * .025)); y++){
      for (let x = 0; x < W; x++) if (data[(y * W + x) * 4 + 3] > 40){ if (x < l) l = x; break; }
      for (let x = W - 1; x >= 0; x--) if (data[(y * W + x) * 4 + 3] > 40){ if (x > r) r = x; break; }
    }
    const q = v => Math.max(0, Math.min(255, Math.round((v - x0) / cw * 255))).toString(16).padStart(2, '0');
    out += r < 0 ? '7f80' : q(l) + q(r + 1);
  }
  return out;
}
const tileStats = { cached: 0, made: 0, failed: 0 };
async function tileFor(img){
  const h = crypto.createHash('sha1').update(img).digest('hex').slice(0, 20);
  const pngPath = `${CACHE}/${h}.png`, metaPath = `${CACHE}/${h}.json`;
  try {
    const [png, meta] = await Promise.all([fs.readFile(pngPath), fs.readFile(metaPath, 'utf8')]);
    const m = JSON.parse(meta);
    if (m.card && !m.aiNo){
      if (await exists(`${AIC}/${h}.webp`) || await exists(`${AIC}/${h}.bad`)) throw new Error('remake with the AI cut');
      aiTodo.set(h, fullImg(img)); aiStats.waiting++;
    }
    if (!m.card && (!m.pf || m.pf.length !== 36)){ m.pf = await profileOf(png, m.aspect || 1); await fs.writeFile(metaPath, JSON.stringify(m)); }
    tileStats.cached++; return { png, meta: m };
  } catch {}
  const t = await makeTile(fullImg(img), h);
  if (!t.meta.card) t.meta.pf = await profileOf(t.png, t.meta.aspect || 1);
  await fs.writeFile(pngPath, t.png); await fs.writeFile(metaPath, JSON.stringify(t.meta));
  tileStats.made++; return t;
}
async function pool(items, n, fn){
  let i = 0; const workers = Array.from({ length: n }, async () => { while (i < items.length){ const k = i++; await fn(items[k], k); } });
  await Promise.all(workers);
}

// Finished pages are kept between runs, keyed by exactly which photos they hold and in what order.
// A refresh then only re-draws the pages that really changed (a new photo, a product added or sold out);
// every other page is copied straight from the cache, which is what makes frequent refreshes cheap.
const PCACHE = '.cache/pages1';
const pageStats = { cached: 0, made: 0 }, pagesUsed = new Set();
const imgHash = img => crypto.createHash('sha1').update(img).digest('hex').slice(0, 20);
async function copyAll(pairs){ for (const [from, to] of pairs) await fs.copyFile(from, to); }

// pack one section into texture pages
async function packSection(key, items, opts = {}){
  const ok = [];
  const tiles = new Array(items.length);
  await pool(items, 8, async (it, k) => {
    try { tiles[k] = await tileFor(it.img); } catch (e){ tileStats.failed++; }
  });
  items.forEach((it, k) => { if (tiles[k]) ok.push({ it, t: tiles[k] }); });
  const pages = [], pagesM = [], pagesS = [], products = [];
  for (let pg = 0; pg * PER_PAGE < ok.length; pg++){
    const chunk = ok.slice(pg * PER_PAGE, (pg + 1) * PER_PAGE);
    const rows = Math.ceil(chunk.length / PC);
    const big = `atlas/${key}-${pg}.webp`, small = `atlas/${key}-${pg}-m.webp`, tiny = `atlas/${key}-${pg}-s.webp`;
    // HD pieces: 2 rows x half width at 512 px per product (crisp close-ups within 4096-wide textures)
    const hd = [];
    const pkey = crypto.createHash('sha1').update(JSON.stringify([5, PC, TPX, TILE, HQ, HC, !!opts.noBasis, !!BASISU, chunk.map(({ it, t }) => imgHash(it.img) + (t.meta.ai ? 'a' : ''))])).digest('hex').slice(0, 24);
    const pdir = `${PCACHE}/${pkey}`, bigBn = big.replace('.webp', '.basis'); pagesUsed.add(pkey);
    // every file of this page: [name in the cache, name on the site]
    const files = [['big.webp', big], ['m.webp', small], ['s.webp', tiny]];
    for (let rp = 0; rp * HQ < rows; rp++) for (const hk of ['a', 'b']) files.push([`h${rp}${hk}.webp`, `atlas/${key}-${pg}-h${rp}${hk}.webp`]);
    let hit = false;
    try {
      const mark = JSON.parse(await fs.readFile(`${pdir}/ok.json`, 'utf8'));
      await copyAll(files.map(([c, o]) => [`${pdir}/${c}`, `${OUT}/${o}`]));
      if (mark.basis) await fs.copyFile(`${pdir}/big.basis`, `${OUT}/${bigBn}`);
      for (let rp = 0; rp * HQ < rows; rp++) hd.push({ rows: Math.min(HQ, rows - rp*HQ), a: `atlas/${key}-${pg}-h${rp}a.webp`, b: `atlas/${key}-${pg}-h${rp}b.webp` });
      const page = { src: big, rows, hd }; if (mark.basis) page.srcB = bigBn;
      pages.push(page); pagesM.push(small); pagesS.push(tiny);
      chunk.forEach(({ it, t }, i) => products.push({ ...it, pg, tile: i, ...t.meta }));
      pageStats.cached++; hit = true;
    } catch {}
    if (hit) continue;
    hd.length = 0;
    const full = await sharp({ create: { width: PC*TPX, height: rows*TPX, channels: 4, background: { r:0, g:0, b:0, alpha:0 } } })
      .composite(chunk.map(({ t }, i) => ({ input: t.png, left: (i % PC) * TPX, top: Math.floor(i / PC) * TPX }))).png().toBuffer();
    for (let rp = 0; rp * HQ < rows; rp++){
      const qr = Math.min(HQ, rows - rp*HQ), piece = { rows: qr };
      for (const [hk, hx] of [['a', 0], ['b', 1]]){
        const src = `atlas/${key}-${pg}-h${rp}${hk}.webp`;
        await sharp(full).extract({ left: hx*HC*TPX, top: rp*HQ*TPX, width: HC*TPX, height: qr*TPX }).webp({ quality: 76, alphaQuality: 82 }).toFile(`${OUT}/${src}`);
        piece[hk] = src;
      }
      hd.push(piece);
    }
    const bigPng = await sharp(full).resize(PC*TILE, rows*TILE).png().toBuffer();
    await sharp(bigPng).webp({ quality: 76, alphaQuality: 82 }).toFile(`${OUT}/${big}`);
    await sharp(full).resize(PC*TILE/2, rows*TILE/2).webp({ quality: 72, alphaQuality: 78 }).toFile(`${OUT}/${small}`);
    // thumbnail page (32 px per product): loaded once for the whole store so no shelf waits blank for its photos
    await sharp(full).resize(PC*TILE/4, rows*TILE/4).webp({ quality: 68, alphaQuality: 74 }).toFile(`${OUT}/${tiny}`);
    const page = { src: big, rows, hd }, bigB = big.replace('.webp', '.basis');
    if (!opts.noBasis && await toBasis(bigPng, `${OUT}/${bigB}`)) page.srcB = bigB;
    pages.push(page); pagesM.push(small); pagesS.push(tiny);
    chunk.forEach(({ it, t }, i) => products.push({ ...it, pg, tile: i, ...t.meta }));
    // keep the finished page for the next refresh (ok.json is written last, so a half-saved page is never reused)
    try {
      await fs.mkdir(pdir, { recursive: true });
      await copyAll(files.map(([c, o]) => [`${OUT}/${o}`, `${pdir}/${c}`]));
      if (page.srcB) await fs.copyFile(`${OUT}/${bigBn}`, `${pdir}/big.basis`);
      await fs.writeFile(`${pdir}/ok.json`, JSON.stringify({ basis: !!page.srcB }));
    } catch (e){ console.log('page cache save failed', key, pg, e.message); }
    pageStats.made++;
  }
  return { cols: PC, pages, pagesM, pagesS, products };
}

async function main(){
  await loadPhotoFix();
  await fs.mkdir(`${OUT}/atlas`, { recursive: true });
  await fs.mkdir(BCACHE, { recursive: true });
  await fs.mkdir(`${OUT}/data`, { recursive: true });
  await fs.mkdir(`${OUT}/assets`, { recursive: true });
  await fs.mkdir(CACHE, { recursive: true });
  await fs.mkdir(PCACHE, { recursive: true });

  // logo
  try {
    const lr = await fetch('https://cdn.salla.sa/yKErG/pn5LJ3wpLeNIgU15HaDHqkSBOEversEv0QQOmwp8.png', { headers: { 'User-Agent': headers['User-Agent'] } });
    if (lr.ok) await sharp(Buffer.from(await lr.arrayBuffer())).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).png().toFile(`${OUT}/assets/logo.png`);
  } catch (e){ console.warn('logo', e.message); }

  // 1) prescription medicines to hide
  const rx = new Set();
  for (const c of RX_CATS) (await listAll(catQuery(c))).forEach(p => rx.add(String(p.id)));
  console.log('hidden prescription products:', rx.size);

  // 2) main sections, deduplicated, grouped by the store's own sub-categories (deepest level)
  const tree = ((await getJSON(`${API}/categories`)) || {}).data || [];
  const nodes = new Map();
  const walk = n => { if (n.id_ !== undefined) nodes.set(String(n.id_), n); (n.sub_categories || []).forEach(walk); };
  tree.forEach(walk);
  // Makeup (lipstick, gloss, powder, foundation and the rest) is no longer sold by the pharmacy: everything filed under the
  // store's «المكياج» category (2113368549, every level under it) stays out of the 3D store, and so does any product whose
  // name says it is makeup. Makeup removers live elsewhere («مزيلات المكياج») and stay.
  // (the «المكياج» category itself is hidden, so its products are found through every category whose name says makeup,
  // such as «عروض المكياج», and everything under those; categories of makeup removers are kept)
  { const MK_ROOT = '2113368549', all = []; const keep = n => /مزيل/.test(n.name || '');
    const down = n => { if (keep(n)) return; if (n.id_ !== undefined) all.push(n.id_); (n.sub_categories || []).forEach(down); };
    if (nodes.get(MK_ROOT)) down(nodes.get(MK_ROOT)); else all.push(MK_ROOT);
    // a mixed department such as «المكياج والاكسسوارات» is not makeup as a whole (it also holds accessories, hair
    // accessories, tweezers): it is not taken itself, only the makeup categories inside it, each by its own name
    for (const n of nodes.values()) if (/مكياج|ميك ?اب/.test(n.name || '') && !/اكسسوار|إكسسوار/.test(n.name || '') && !keep(n) && !all.includes(n.id_)) down(n);
    console.log('makeup categories:', all.map(i => (nodes.get(String(i)) || {}).name || i).join(' | '));
    let n0 = rx.size; for (const c of all) (await listAll(catQuery(c))).forEach(p => rx.add(String(p.id)));
    console.log('makeup left out:', rx.size - n0, 'products from', all.length, 'categories'); }
  const leavesOf = id => {
    const n = nodes.get(String(id)); if (!n) return [{ id, name: null }];
    const out = [], rec = m => { const subs = (m.sub_categories || []).filter(c => c.id_ !== undefined); if (!subs.length) out.push({ id: m.id_, name: m.name }); else subs.forEach(rec); };
    rec(n); return out;
  };
  const seen = new Set(), main = {}, subOrder = {};
  const whole = listAll('per_page=50');   // the long whole-store listing runs alongside the category ones
  const qs = []; for (const sec of MAIN) for (const c of sec.cats){ for (const leaf of leavesOf(c)) qs.push(catQuery(leaf.id)); qs.push(catQuery(c)); }
  await prefetch([...new Set(qs)]); await whole;
  for (const sec of MAIN){
    const list = [], order = [];
    const take = (p, sub) => {
      const id = String(p.id);
      if (seen.has(id) || rx.has(id) || mkName(p) || !inStock(p) || !(p.image && p.image.url)) return;
      seen.add(id); list.push({ ...toItem(p), sub: sub || '' });
    };
    for (const c of sec.cats){
      for (const leaf of leavesOf(c)){
        if (leaf.name && !order.includes(leaf.name)) order.push(leaf.name);
        for (const p of await listAll(catQuery(leaf.id))) take(p, leaf.name);
      }
      for (const p of await listAll(catQuery(c))) take(p, '');   // anything filed only at the top level
    }
    main[sec.key] = list; subOrder[sec.key] = order;
    console.log(sec.key, list.length, 'sub-categories', order.length);
  }
  // 3) everything else that is in stock → "منتجات متنوعة"
  const other = [];
  for (const p of await listAll('per_page=50')){
    const id = String(p.id);
    if (seen.has(id) || rx.has(id) || mkName(p) || !inStock(p) || !(p.image && p.image.url)) continue;
    seen.add(id); other.push(toItem(p));
  }
  main.other = other; console.log('other', other.length);

  // 4) promotion fixtures (subsets) + best sellers + quick-grab counter items
  const promo = {};
  for (const sec of PROMO){
    promo[sec.key] = (await listAll(catQuery(sec.cats[0]), PROMO_MAX * 2)).filter(p => inStock(p) && p.image && p.image.url && !rx.has(String(p.id)) && !mkName(p)).slice(0, PROMO_MAX).map(toItem);
  }
  { const q = new URLSearchParams({ source: 'selected' }); BEST.forEach(id => q.append('source_value[]', id));
    promo.best = (await listAll(q.toString())).filter(p => inStock(p) && p.image && p.image.url).map(toItem); }
  const allMain = Object.values(main).flat();
  promo.quick = allMain.filter(p => QUICK.test(p.name)).slice(0, 120);
  console.log('quick-grab items:', promo.quick.length);

  // merchandiser shelf order: sub-category (store order) → strongest-selling brand blocks first
  // (front of the aisle) → inside each block best sellers first, so they land on the eye-level shelves
  for (const k of Object.keys(main)){
    const ord = subOrder[k] || [], si = p => { const i = ord.indexOf(p.sub); return i < 0 ? 9999 : i; };
    const soldSum = {}; main[k].forEach(p => { const key = p.sub + '|' + p.brand; soldSum[key] = (soldSum[key]||0) + (p.sold || 0); });
    main[k].sort((a, b) => si(a) - si(b) || (!a.brand) - (!b.brand)
      || soldSum[b.sub + '|' + b.brand] - soldSum[a.sub + '|' + a.brand]
      || a.brand.localeCompare(b.brand, 'ar')
      || (b.sold || 0) - (a.sold || 0)
      || a.name.localeCompare(b.name, 'ar'));
  }

  // 4.5) hide the pink "no photo yet" placeholder: identical image content under many different URLs
  const everything = [...Object.values(main).flat(), ...Object.values(promo).flat()];
  const uniqImgs = [...new Set(everything.map(p => p.img))];
  const metaByImg = new Map();
  await pool(uniqImgs, 8, async img => { try { metaByImg.set(img, (await tileFor(img)).meta); } catch {} });
  const bySig = new Map();
  for (const [img, m] of metaByImg){ if (!m.sig) continue; if (!bySig.has(m.sig)) bySig.set(m.sig, []); bySig.get(m.sig).push(img); }
  const ph = new Set();
  for (const imgs of bySig.values()){
    const m = metaByImg.get(imgs[0]);
    if (imgs.length >= 4 && (m.pk || 0) >= .5) imgs.forEach(u => ph.add(u));
  }
  for (const [img, m] of metaByImg) if (m.sig && PLACEHOLDER_SIGS.has(m.sig)) ph.add(img);
  const refPsig = new Set(), refAh = [];
  for (const u of PLACEHOLDER_REFS){
    try {
      const r = await fetch(u, { headers: { 'User-Agent': headers['User-Agent'] } }); if (!r.ok) continue;
      const rb = Buffer.from(await r.arrayBuffer());
      const { data: rd } = await sharp(rb).rotate().flatten({ background: '#ffffff' }).resize(600, 600, { fit: 'contain', background: '#ffffff' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      refPsig.add(crypto.createHash('sha1').update(rd).digest('hex').slice(0, 16));
      refAh.push(await dHash(rb));
    } catch (e){ console.warn('placeholder ref', u.slice(-20), e.message); }
  }
  console.log('placeholder refs loaded:', refAh.length);
  let nearest = 999;
  for (const [img, m] of metaByImg){
    const d = m.ah ? Math.min(...refAh.map(a => hamming(a, m.ah))) : 999;
    nearest = Math.min(nearest, d);
    if ((m.psig && refPsig.has(m.psig)) || d <= 10) ph.add(img);
  }
  console.log('placeholder nearest hamming across catalog:', nearest);
  for (const u of uniqImgs) if (/placeholder|no[-_]?image/i.test(u)) ph.add(u);
  let hiddenPh = 0;
  for (const k of Object.keys(main)){ const n0 = main[k].length; main[k] = main[k].filter(p => !ph.has(p.img)); hiddenPh += n0 - main[k].length; }
  for (const k of Object.keys(promo)) promo[k] = promo[k].filter(p => !ph.has(p.img));
  console.log('hidden placeholder photos:', hiddenPh);

  // 5) textures
  const result = { v: 2, build: Date.now().toString(36), generated: new Date().toISOString(), tile: TILE, storeUrl: 'https://ibrand.com.sa/ar/', imgBase: 'https://cdn.salla.sa/yKErG/', sections: {}, mainKeys: Object.keys(main), promoKeys: Object.keys(promo) };
  for (const [k, items] of [...Object.entries(main), ...Object.entries(promo)]){
    if (!items.length) continue;
    result.sections[k] = await packSection(k, items);
    console.log('packed', k, result.sections[k].products.length, 'pages', result.sections[k].pages.length);
  }
  // 5b) a second atlas ordered exactly like the shelves of the experimental plan page (zones, category-then-brand
  // order from the merchandising file — the same rules as prep() in scripts/plan-layout.js), so products that sit
  // together on its shelves also sit together in the photo pages
  try {
    const imf = JSON.parse(await fs.readFile('static/plan/imf.json', 'utf8')).p;
    // the store's departments: from static/plan/secs.json when the published page is shrunk, else read from index.html
    let secs = null; try { secs = JSON.parse(await fs.readFile('static/plan/secs.json', 'utf8')); } catch(e){}
    if (!Array.isArray(secs) || !secs.length){ const html = await fs.readFile('index.html', 'utf8');
      secs = [...html.matchAll(/^\s*\{key:'(\w+)',[^\n]*$/gm)].map(m => ({ key: m[1], main: /main:true/.test(m[0]), size: +((m[0].match(/size:([\d.]+)/) || [])[1] || 1) })); }
    const mainOrder = secs.filter(s => s.main && result.sections[s.key] && result.sections[s.key].products.length).map(s => s.key);
    const SECZ = { baby:0, meds:1, vit:2, devices:2, pets:2, daily:3, other:3, skin:4, hair:4, makeup:4 };
    const BWm = 1.2, CAP = { 0: 4 * (BWm - .03) * .5, 1: 6 * (BWm - .03) * .5 };   // floor gondola: 1.2 m bays with 4 shelves, wall unit: 6
    const widthOf = (p, size) => { const base = .22 * Math.min(1.45, Math.max(.75, size * .9)); const a = p.card ? 1 : (p.aspect || 1); let h = base * (p.card ? .8 : 1), w = h * a; if (w > base * 1.5){ w = base * 1.5; h = w / a; } if (h > .3){ h = .3; w = h * a; } return w; };
    const zones = [0, 1, 2, 3, 4].map(() => ({ 0: [], 1: [] }));
    const subIdx = new Map();
    mainOrder.forEach((k, ki) => { const size = (secs.find(s => s.key === k) || {}).size || 1;
      result.sections[k].products.forEach((p, i) => {
        const m = imf[String(p.id)], o = { p, k, o: i, w: widthOf(p, size), b: String(p.brandId || p.brand || '') };
        if (m){ o.z = m[0]; o.s = [m[1], m[2], m[3]]; o.fc = m[4]; o.ds = m[5]; o.fx = m[6]; o.un = m[7]; }
        else { const sk = k + '|' + (p.sub || ''); let si = subIdx.get(sk); if (si === undefined){ si = subIdx.size; subIdx.set(sk, si); }
          o.z = SECZ[k] === undefined ? 3 : SECZ[k]; o.s = [900 + ki, 9000 + si, 0]; o.fc = 1; o.ds = 2; o.fx = 0; o.un = 0; }
        zones[o.z][o.un].push(o);
      }); });
    const prep = (list, cap) => {
      const uid = o => (!o.b || o.ds === 2) ? null : 'b|' + o.b + '|' + o.s[0] + ':' + o.s[1] + '|' + o.fx;
      const need = {}, home = {};
      list.forEach(o => { const u = uid(o); if (!u) return; need[u] = (need[u] || 0) + (o.w + .012) * Math.min(4, Math.max(o.fc || 1, o.w < .075 ? 2 : 1));
        if (o.ds === 0){ const h = home[u] || (home[u] = {}), kk = o.s[0] + ':' + o.s[1]; h[kk] = (h[kk] || 0) + 1; } });
      const homeOf = {}; Object.keys(home).forEach(u => { const kk = Object.entries(home[u]).sort((a, c) => c[1] - a[1])[0][0].split(':'); homeOf[u] = [+kk[0], +kk[1]]; });
      list.forEach(o => { const u = uid(o), big = !!u && need[u] >= cap, hm = big && homeOf[u];
        o.key = [o.s[0], o.s[1], o.fx, big ? 0 : 1, big ? o.b : '', o.s[2], o.b]; });
      return list.slice().sort((a, c) => { for (let i = 0; i < 7; i++){ const x = a.key[i], y = c.key[i]; if (x !== y) return x < y ? -1 : 1; } return a.k === c.k ? a.o - c.o : (a.k < c.k ? -1 : 1); });
    };
    { let n = 0, m1 = 0, mf = 0; zones.forEach(zz => [0, 1].forEach(u => zz[u].forEach(o => { n++; m1 += o.w + .016; mf += (o.w + .008) * Math.min(4, Math.max(o.fc || 1, o.w < .075 ? 2 : 1)) + .012; })));
      console.log('plan shelf metres', n, 'products; one facing', Math.round(m1), 'm; file facings', Math.round(mf), 'm; matched in file', Object.values(zones).reduce((a, zz) => a + [0, 1].reduce((c, u) => c + zz[u].filter(o => o.s[0] < 900).length, 0), 0)); }
    const planOut = { build: result.build, zones: {}, at: {} };   // the same number as products.json: the page checks they belong together
    for (let z = 0; z < zones.length; z++){
      const ordered = [...prep(zones[z][0], CAP[0]), ...prep(zones[z][1], CAP[1])];
      if (!ordered.length) continue;
      const sec = await packSection('pz' + z, ordered.map(o => o.p), { noBasis: true });
      sec.products.forEach(p => { planOut.at[p.id] = [z, p.pg, p.tile]; });
      planOut.zones['pz' + z] = { cols: sec.cols, pages: sec.pages, pagesM: sec.pagesM, pagesS: sec.pagesS };
      console.log('plan zone', z, sec.products.length, 'pages', sec.pages.length);
    }
    await fs.mkdir(`${OUT}/data`, { recursive: true });
    await fs.writeFile(`${OUT}/data/plan.json`, JSON.stringify(planOut));
  } catch (e){ console.warn('plan atlas skipped:', e.message); }
  console.log('tiles', tileStats);
  // drop cached pages nothing uses any more, so the cache does not grow for ever
  try { let gone = 0; for (const d of await fs.readdir(PCACHE)) if (!pagesUsed.has(d)){ await fs.rm(`${PCACHE}/${d}`, { recursive: true, force: true }); gone++; }
    console.log('pages', pageStats, 'stale cache entries removed', gone); } catch (e){ console.log('pages', pageStats); }
  console.log('basis pages', BASISU ? bStats : 'disabled (no BASISU)');
  if (!Object.keys(result.sections).length) throw new Error('No products fetched — storefront API unreachable?');
  result.counts = { onShelves: Object.keys(main).reduce((a, k) => a + (result.sections[k] ? result.sections[k].products.length : 0), 0), hiddenRx: rx.size };

  // 6) brand logos for shelf headers (brands with 10+ products in a section)
  const want = new Map();
  for (const k of Object.keys(main)){
    const sec = result.sections[k]; if (!sec) continue;
    const n = {}; sec.products.forEach(p => { if (p.brandId) n[p.brandId] = (n[p.brandId]||0) + 1; });
    sec.products.forEach(p => { if (p.brandId && n[p.brandId] > 10) want.set(p.brandId, p.brand); });
  }
  const logoUrl = {}, logoByName = {};
  let burl = `${API}/brands?per_page=100`;
  for (let page = 0; burl && page < 30; page++){
    const j = await getJSON(burl, 2); if (!j) break;
    for (const b of j.data || []){ const u = b.logo || (b.image && (b.image.url || b.image)) || b.banner; if (b.id && typeof u === 'string' && u.startsWith('http')){ logoUrl[String(b.id)] = u; if (b.name) logoByName[String(b.name).trim()] = u; } }
    burl = (j.cursor && j.cursor.next) || null;
    await sleep(150);
  }
  const BW = 320, BH = 128, BCOLS = 10, bcomps = [], brands = {};
  for (const [id, name] of want){
    const u = logoUrl[id] || logoByName[String(name).trim()]; if (!u) continue;   // duplicate brand records: reuse the logo of a same-named brand
    try {
      const r = await fetch(u, { headers: { 'User-Agent': headers['User-Agent'] } }); if (!r.ok) continue;
      const trimmed = await sharp(Buffer.from(await r.arrayBuffer())).flatten({ background:'#ffffff' }).trim({ threshold: 18 }).toBuffer();
      const png = await sharp(trimmed).resize(BW - 24, BH - 20, { fit:'contain', background:'#ffffff' }).extend({ top:10, bottom:10, left:12, right:12, background:'#ffffff' }).png().toBuffer();
      const i = Object.keys(brands).length;
      bcomps.push({ input: png, left: (i % BCOLS) * BW, top: Math.floor(i / BCOLS) * BH });
      brands[id] = { name, tile: i };
    } catch (e){ console.warn('brand logo', id, e.message); }
  }
  if (bcomps.length){
    const brows = Math.ceil(bcomps.length / BCOLS);
    await sharp({ create: { width: BCOLS*BW, height: brows*BH, channels: 3, background: '#ffffff' } }).composite(bcomps).webp({ quality: 85 }).toFile(`${OUT}/atlas/brands.webp`);
    result.brandAtlas = { src: 'atlas/brands.webp', cols: BCOLS, rows: brows, w: BW, h: BH };
  }
  result.brands = brands;
  console.log('brand logos', Object.keys(brands).length, 'of', want.size);
  const missing = [...want].filter(([id]) => !brands[id]).map(([id, name]) => name).sort((a, b) => a.localeCompare(b, 'ar'));
  console.log('MISSING LOGOS ' + missing.length + ': ' + missing.join(' | '));
  // a refresh that could not read the whole store must never replace a good one with half-empty shelves
  if (listBroken) throw new Error('store listings were cut short ' + listBroken + ' time(s) — keeping the previous build');
  try { await fs.mkdir(AIC, { recursive: true }); await fs.writeFile('ai-todo.json', JSON.stringify([...aiTodo].map(([h, url]) => ({ h, url })))); } catch (e){ console.log('ai todo not written', e.message); }
  console.log('ai cut', JSON.stringify(aiStats), 'todo', aiTodo.size);
  console.log('ON SHELVES', result.counts.onShelves, 'hidden Rx', rx.size, 'skipped hidden/out-of-stock', skippedUnavail);
  // offers: every running multi-buy offer has its own category in the store, named like "ميدو 1+1 (5/12/2026)".
  // Products in it carry the offer (of) and its last day (oe), so the shelves can flag them.
  try {
    const leaves = []; const rec = n => { const subs = n.sub_categories || []; if (!subs.length) leaves.push(n); else subs.forEach(rec); }; tree.forEach(rec);
    const offer = new Map();
    for (const n of leaves){
      const m = /(\d+)\s*\+\s*(\d+)\s*(%?)/.exec(n.name || ''); if (!m || n.id_ === undefined) continue;
      const e = /\((\d{1,2}\/\d{1,2})(?:\/\d{2,4})?\)/.exec(n.name);
      for (const p of await listAll(catQuery(n.id_))) if (!offer.has(String(p.id))) offer.set(String(p.id), { of: m[1] + '+' + m[2] + m[3], oe: e ? e[1] : '' });
    }
    let marked = 0;
    for (const sec of Object.values(result.sections)) for (const p of sec.products || []){ const o = offer.get(String(p.id)); if (o){ p.of = o.of; if (o.oe) p.oe = o.oe; marked++; } }
    console.log('offer products', offer.size, 'marked on shelves', marked, 'labels', [...new Set([...offer.values()].map(o => o.of))].join(' '));
  } catch (e){ console.log('offers skipped:', e.message); }
  // what only the build needs (photo fingerprints used to spot placeholder photos and to cache the cut-outs) stays out of
  // the published file: random-looking text does not compress, and it was a third of what every visitor downloads
  try { for (const sec of Object.values(result.sections || {})) for (const p of sec.products || []){ delete p.sig; delete p.psig; delete p.ah; delete p.pk; delete p.ai; delete p.aiNo; } } catch (e){ console.warn('trim skipped:', e.message); }
  if (Object.keys(PHOTOFIX).length) console.log('PHOTO NOTES used (records):', photoFixed);
  // Units sold and barcodes are the store's own business figures: they never go in the published file. The shelves were
  // already ordered by them above; what the page still needs is a coarse popularity grade (pop 0-5) and the brands
  // ranked by sales (topBrands). The real figures go to .private/ for the build's own jobs (photo search, control panel).
  const PRIV = process.env.PRIVATE || '.private', sales = {};
  try {
    const all = new Map(); for (const sec of Object.values(result.sections || {})) for (const p of sec.products || []) if (!all.has(p.id)) all.set(p.id, p);
    const list = [...all.values()].sort((a, b) => (b.sold || 0) - (a.sold || 0)), n = list.length || 1, brands = {};
    list.forEach((p, i) => { const s = p.sold || 0, q = i / n; sales[p.id] = s; p.pop = !s ? 0 : q < .01 ? 5 : q < .05 ? 4 : q < .15 ? 3 : q < .4 ? 2 : 1;
      if (p.brandId) brands[p.brandId] = (brands[p.brandId] || 0) + s; });
    for (const sec of Object.values(result.sections || {})) for (const p of sec.products || []){ p.pop = all.get(p.id).pop; delete p.sold; }
    result.topBrands = Object.keys(brands).filter(b => brands[b] > 0).sort((a, b) => brands[b] - brands[a]).slice(0, 30);
  } catch (e){ console.warn('sales grading failed:', e.message); for (const sec of Object.values(result.sections || {})) for (const p of sec.products || []) delete p.sold; }
  await fs.writeFile(`${OUT}/data/products.json`, JSON.stringify(result));
  try { await fs.mkdir(PRIV, { recursive: true }); await fs.writeFile(`${PRIV}/sku.json`, JSON.stringify(SKU)); await fs.writeFile(`${PRIV}/sales.json`, JSON.stringify(sales)); console.log('BARCODES', Object.keys(SKU).length, 'kept private'); } catch (e){ console.warn('private files not written:', e.message); }
}

main().catch(e => { console.error(e); process.exit(1); });
