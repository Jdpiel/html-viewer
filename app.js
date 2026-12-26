'use strict';
const $ = s => document.querySelector(s);
const BASE = new URL('./', location.href).pathname;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const MIME = { html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', txt: 'text/plain', md: 'text/plain', twee: 'text/plain', tw: 'text/plain', csv: 'text/plain', log: 'text/plain', xml: 'text/xml', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', heic: 'image/heic', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm' };
const ext = n => (n.match(/\.([^.]+)$/) || ['', ''])[1].toLowerCase();
const mime = n => MIME[ext(n)] || 'application/octet-stream';
const isHtml = n => /^(x?html?)$/.test(ext(n));
const mediaKind = n => { const m = mime(n).split('/')[0]; return ['image', 'video', 'audio'].includes(m) ? m : ''; };
const size = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB';
const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;   // one shared copy: making one per comparison is slow
const dates = new Intl.DateTimeFormat();
const byName = (a, b) => (a.kind === b.kind ? collate(a.name, b.name) : a.kind === 'folder' ? -1 : 1);

/* ---------- database ---------- */
let dbp;
function openDB() {
  return dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('html-viewer', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      const n = d.createObjectStore('nodes', { keyPath: 'id' });
      n.createIndex('path', ['parent', 'name'], { unique: true });
      n.createIndex('parent', 'parent');
      d.createObjectStore('blobs');
      d.createObjectStore('kv');
      d.createObjectStore('meta');
    };
    r.onsuccess = () => { const d = r.result; d.onclose = () => { dbp = null; }; d.onversionchange = () => { d.close(); dbp = null; }; ok(d); };
    r.onerror = () => { dbp = null; no(r.error); };
  });
}
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function tx(stores, mode, fn, retry = true) {
  try {
    const t = (await openDB()).transaction(stores, mode);
    const done = new Promise((ok, no) => { t.oncomplete = ok; t.onabort = () => no(t.error || new DOMException('Storage stopped', 'AbortError')); });
    done.catch(() => {});
    const out = await fn(...[].concat(stores).map(s => t.objectStore(s)));
    await done;
    return out;
  } catch (e) {
    if (retry && ['InvalidStateError', 'UnknownError'].includes(e.name)) { dbp = null; return tx(stores, mode, fn, false); }
    throw e;
  }
}
/* File details (names, sizes, dates; never contents) are read once at start and then kept in memory,
   so opening a folder costs the same however large the library is. Every change is written to both. */
const mem = { writing: 0, saveT: 0, saved: false, ready: false, by: new Map(), kids: new Map(), late: [], loading: null, stale: true };
function memPut(n) {
  if (!mem.ready) { mem.late.push(() => memPut(n)); return; }
  const old = mem.by.get(n.id); if (old && old.parent !== n.parent) mem.kids.get(old.parent).delete(n.id);
  mem.by.set(n.id, { ...n }); let k = mem.kids.get(n.parent); if (!k) mem.kids.set(n.parent, k = new Set()); k.add(n.id); mem.stale = true;
}
function memDel(id) {
  if (!mem.ready) { mem.late.push(() => memDel(id)); return; }
  const old = mem.by.get(id); if (!old) return;
  mem.by.delete(id); mem.kids.get(old.parent).delete(id); mem.kids.delete(id); mem.stale = true;
}
/* The list is also saved as one compact record, because reading thousands of separate ones at launch is slow.
   Any change to a file deletes that record in the same transaction, so a stale copy can never be used. */
async function nodeTx(stores, fn, after) {
  mem.writing++; mem.saved = false;
  try {
    const out = await tx([...new Set([...stores, 'meta'])], 'readwrite', (...s) => { s[[...new Set([...stores, 'meta'])].indexOf('meta')].delete('index'); return fn(...s); });
    after(out); return out;
  } finally { mem.writing--; clearTimeout(mem.saveT); mem.saveT = setTimeout(saveIndex, 2500); }
}
function saveIndex() {
  if (mem.saved || mem.writing || !mem.ready) return;
  mem.saved = true; setMeta('index', JSON.stringify([...mem.by.values()])).catch(() => { mem.saved = false; });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) saveIndex(); });
function loadIndex() {
  return mem.loading ||= (async () => {
    const quick = await tx('meta', 'readonly', m => req(m.get('index')));
    const all = quick ? JSON.parse(quick) : await tx('nodes', 'readonly', n => req(n.getAll()));
    mem.saved = !!quick; if (!quick) mem.saveT = setTimeout(saveIndex, 1000);
    for (const n of all) { mem.by.set(n.id, n); let k = mem.kids.get(n.parent); if (!k) mem.kids.set(n.parent, k = new Set()); k.add(n.id); }
    mem.ready = true; for (const f of mem.late.splice(0)) f();
  })().catch(e => { mem.loading = null; mem.by.clear(); mem.kids.clear(); throw e; });
}
const copy = n => (n ? { ...n } : undefined);
const getNode = async id => (mem.ready ? copy(mem.by.get(id)) : tx('nodes', 'readonly', n => req(n.get(id))));
const getBlob = id => tx('blobs', 'readonly', b => req(b.get(id)));
const children = async id => (mem.ready ? [...(mem.kids.get(id) || [])].map(k => copy(mem.by.get(k))) : tx('nodes', 'readonly', n => req(n.index('parent').getAll(id))));
const childNamed = (p, name) => tx('nodes', 'readonly', n => req(n.index('path').get([p, name])));
const putNode = node => nodeTx(['nodes'], n => req(n.put(node)), () => memPut(node));
const setMeta = (k, v) => tx('meta', 'readwrite', m => req(m.put(v, k)));

const VERSION = 14;
async function writeFile(parent, name, blob) {
  return nodeTx(['nodes', 'blobs'], async (n, b) => {
    const old = await req(n.index('path').get([parent, name]));
    if (old && old.kind === 'folder') throw Error(`There is already a folder called ${name}`);
    const node = { ...(old || { id: uid(), parent, name, kind: 'file' }), size: blob.size, type: mime(name), mtime: Date.now() };
    n.put(node); b.put(blob, node.id);
    return node;
  }, memPut);
}
async function ensureFolder(parent, name) {
  return nodeTx(['nodes'], async n => {
    const old = await req(n.index('path').get([parent, name]));
    if (old) return old;
    const node = { id: uid(), parent, name, kind: 'folder', mtime: Date.now() };
    n.put(node); return node;
  }, memPut);
}
async function freeName(parent, name) {
  const used = new Set((await children(parent)).map(n => n.name));
  if (!used.has(name)) return name;
  const m = name.match(/^(.*?)(\.[^.]*)?$/);
  for (let i = 2; ; i++) { const t = `${m[1]} ${i}${m[2] || ''}`; if (!used.has(t)) return t; }
}
async function pathOf(node) {
  const parts = [node.name];
  while (node.parent !== 'root') { node = await getNode(node.parent); parts.unshift(node.name); }
  return parts;
}

/* ---------- small UI pieces ---------- */
let toastT;
function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); if (ms) toastT = setTimeout(() => t.classList.remove('on'), ms);
}
function fail(e) {
  console.error(e);
  toast(e && e.name === 'QuotaExceededError' ? 'Your iPhone has no room left for this. Free up some space and try again.' : 'That did not work: ' + (e && e.message || e), 6000);
}
let sheetDone = null;
/* items: {label, note, value, danger}. An item with run() is called directly from the tap, which iOS needs for sharing. */
function sheet(title, sub, items) {
  if (sheetDone) sheetDone(null);
  return new Promise(ok => {
    const box = $('#sheet'), list = $('#sheetItems');
    $('#sheetTitle').textContent = title; $('#sheetSub').textContent = sub || ''; $('#sheetSub').hidden = !sub;
    list.replaceChildren(...items.map(it => {
      if (it.el) return it.el;
      const b = document.createElement('button');
      if (it.danger) b.className = 'danger'; if (it.main) b.className = 'main';
      b.append(it.label);
      if (it.note) { const s = document.createElement('small'); s.textContent = it.note; b.append(s); }
      b.onclick = () => { if (it.run) it.run(); else sheetDone(it.value); };
      return b;
    }));
    sheetDone = v => { sheetDone = null; box.classList.remove('on'); ok(v); };
    box.classList.add('on');
  });
}
$('#sheet').onclick = e => { if (e.target.id === 'sheet' || e.target.id === 'sheetCancel') sheetDone && sheetDone(null); };

function pick({ multiple = false, folder = false } = {}) {
  return new Promise(ok => {
    const i = document.createElement('input');
    i.type = 'file'; i.multiple = multiple; if (folder) i.webkitdirectory = true;
    i.style.display = 'none'; document.body.append(i);
    i.onchange = () => { ok([...i.files]); i.remove(); };
    i.oncancel = () => { ok([]); i.remove(); };
    i.click();
  });
}
async function give(blob, name) {
  const file = new File([blob], name, { type: mediaKind(name) ? mime(name) : 'application/octet-stream' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

/* ---------- views and theme ---------- */
const state = { tabs: [], active: null, view: 'library' };
const saveState = () => setMeta('state', { tabs: state.tabs.map(t => t.id), active: state.active, view: state.view === 'viewer' ? 'viewer' : 'library' }).catch(() => {});
function setBare(on) {
  document.body.classList.toggle('bare', on);
  if (state.view === 'media' && pic.z > 1) setPic(pic.z, pic.x, pic.y); // keep a zoomed picture inside the new space
}
function show(view) { const was = state.view; state.view = view; if (view === 'viewer') pausePreviews(true); else if (was === 'viewer') pausePreviews(false); if (view !== 'library') stopInline(); document.body.dataset.view = view; if (view !== 'viewer') document.body.classList.remove('full'); if (view !== 'media') setBare(false); }
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $('meta[name=theme-color]').content = t === 'dark' ? '#121614' : '#f3f5f1';
  document.querySelectorAll('.themeBtn').forEach(b => { b.textContent = t === 'dark' ? '☀' : '☾'; b.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'); });
  try { localStorage.setItem('hv-theme', t); } catch (e) {}
  const strip = $('#topStrip'); strip.style.display = 'none'; requestAnimationFrame(() => { strip.style.display = ''; }); // makes iOS re-read the colour
}
document.querySelectorAll('.themeBtn').forEach(b => { b.onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); });

/* ---------- sizes and sorting ---------- */
let sums = new Map(), allNodes = [];   // folder id -> {size, files, mtime, opened}
async function measure() {
  await loadIndex(); if (!mem.stale) return; mem.stale = false;
  const by = mem.by; allNodes = [...by.values()]; sums = new Map();
  const at = id => { let s = sums.get(id); if (!s) sums.set(id, s = { size: 0, files: 0, mtime: 0, opened: 0 }); return s; };
  for (const n of allNodes) if (n.kind === 'file') {
    for (let p = n.parent; p; p = p === 'root' ? null : by.get(p) && by.get(p).parent) {
      const s = at(p); s.size += n.size; s.files++; s.mtime = Math.max(s.mtime, n.mtime); s.opened = Math.max(s.opened, n.opened || 0);
    }
  }
}
const info = n => n.kind === 'folder' ? { size: 0, files: 0, mtime: n.mtime, opened: 0, ...sums.get(n.id) } : { size: n.size, files: 1, mtime: n.mtime, opened: n.opened || 0 };
const nameOnly = (a, b) => collate(a.name, b.name);
const SORTS = {
  name: ['Name', 'A to Z, folders first', byName],
  nameZ: ['Name', 'Z to A, folders first', (a, b) => (a.kind === b.kind ? nameOnly(b, a) : byName(a, b))],
  big: ['Largest', 'Biggest files and folders first', (a, b) => info(b).size - info(a).size || nameOnly(a, b)],
  small: ['Smallest', 'Smallest files and folders first', (a, b) => info(a).size - info(b).size || nameOnly(a, b)],
  fresh: ['Newest', 'Most recently added or changed first', (a, b) => info(b).mtime - info(a).mtime || nameOnly(a, b)],
  old: ['Oldest', 'Least recently added or changed first', (a, b) => info(a).mtime - info(b).mtime || nameOnly(a, b)],
  opened: ['Last opened', 'Most recently opened page first', (a, b) => info(b).opened - info(a).opened || nameOnly(a, b)],
  type: ['Type', 'Folders, then grouped by file type', (a, b) => (a.kind !== b.kind ? byName(a, b) : ext(a.name).localeCompare(ext(b.name)) || nameOnly(a, b))]
};
const order = () => (SORTS[look.sort] || SORTS.name)[2];
const count = n => n.toLocaleString() + (n === 1 ? ' file' : ' files');

/* ---------- library ---------- */
let cwd = 'root', listing = [], indexWait = false;
const spots = new Map();   // folder id -> how far down it was scrolled
$('#scroll').addEventListener('scroll', () => { if (state.view === 'library' && !$('#filter').value) spots.set(cwd, $('#scroll').scrollTop); }, { passive: true });
const backToSpot = () => { $('#scroll').scrollTop = spots.get(cwd) || 0; };
function drawPath(trail) {
  const nav = $('#path'); nav.hidden = !trail.length;
  nav.replaceChildren(...[{ id: 'root', name: 'Files' }, ...trail].flatMap((n, i, all) => {
    const b = document.createElement('button'), here = i === all.length - 1;
    b.textContent = n.name;
    if (here) b.setAttribute('aria-current', 'page');
    b.onclick = () => (here ? toTop() : openFolder(n.id).catch(fail));
    return i ? [Object.assign(document.createElement('i'), { textContent: '›' }), b] : [b];
  }));
  nav.scrollLeft = nav.scrollWidth;
}
const icon = n => n.kind === 'folder' ? ['DIR', 'dir'] : isHtml(n.name) ? ['HTML', 'html'] : mediaKind(n.name) ? [mediaKind(n.name) === 'image' ? 'IMG' : mediaKind(n.name) === 'video' ? 'VID' : 'AUD', 'media'] : [(ext(n.name) || 'FILE').slice(0, 4).toUpperCase(), 'other'];
async function openFolder(id) {
  const kids = await children(id);
  if (mem.ready) await measure();
  else if (!indexWait) { indexWait = true; measure().then(() => { if (state.view === 'library') openFolder(cwd).catch(fail); }, fail); } // sizes appear once they are known
  const from = cwd, trail = [];
  if (id !== 'root') for (let n = await getNode(id); n; n = n.parent === 'root' ? null : await getNode(n.parent)) trail.unshift(n);
  if (id !== from && trail.some(n => n.parent === from)) spots.delete(id); // going deeper starts at the top; going back returns to your place
  cwd = id; listing = kids.sort(order());
  $('#filter').value = ''; drawPath(trail);
  if (id === 'root') { $('#folderName').textContent = 'Files'; $('#up').hidden = true; }
  else { const n = await getNode(id); $('#folderName').textContent = n.name; $('#up').hidden = false; $('#up').onclick = () => openFolder(n.parent); }
  const same = from === id; draw(); if (!same || $('#scroll').scrollTop !== (spots.get(cwd) || 0)) backToSpot();
}
let drawT = 0, drawn = '', rowEls = new Map(), fillTo = () => {};
/* Tiles are square plus three lines of text. Working out the height exactly keeps the list from shifting. */
function tileSize() {
  const w = $('#scroll').clientWidth - 24, cols = Math.max(1, Math.floor((w + 10) / 114)), tile = (w - (cols - 1) * 10) / cols + 64;
  $('#list').style.setProperty('--tile', tile + 'px');
  return look.grid ? { cols, h: tile + 10 } : { cols: 1, h: look.previews ? 85 : 61 };
}
addEventListener('resize', () => tileSize());
const signature = () => [cwd, look.grid, look.previews, mem.ready, $('#filter').value, ...listing.map(n => { const i = info(n); return n.id + n.name + i.size + '/' + i.files + '/' + n.mtime; })].join('|');
function draw() {
  const sig = signature();
  if (sig === drawn) return; // nothing changed: leave the list exactly as it is
  drawn = sig;
  const q = $('#filter').value.trim().toLowerCase();
  const rows = q ? listing.filter(n => n.name.toLowerCase().includes(q)) : listing;
  resetPreviews(); clearTimeout(drawT);
  $('#list').className = look.grid ? 'grid' : ''; $('#list').classList.toggle('pv', look.previews); const { cols, h } = tileSize(); rowEls = new Map();
  const add = part => { const f = document.createDocumentFragment(); for (const n of part) {
    const li = document.createElement('li'), b = document.createElement('button'), m = document.createElement('button');
    const [t, c] = icon(n);
    b.className = 'row'; b.innerHTML = '<i></i><span><b></b><small></small></span>';
    b.firstChild.textContent = t; b.firstChild.className = c;
    b.querySelector('b').textContent = n.name;
    b.querySelector('small').textContent = n.kind === 'folder' ? !mem.ready ? 'Folder' : size(info(n).size) + (look.grid ? '' : ' · ' + count(info(n).files)) : size(n.size) + (look.grid ? '' : ' · ' + dates.format(n.mtime));
    m.className = 'more'; m.textContent = '⋯'; m.setAttribute('aria-label', 'More for ' + n.name);
    b.onclick = () => openNode(n).catch(fail); m.onclick = () => nodeMenu(n).catch(fail);
    li.append(b, m); f.append(li); rowEls.set(n.id, li);
    if (look.previews && n.kind === 'file' && /image|video/.test(mediaKind(n.name))) watchPreview(b.firstChild, n);
  } $('#list').append(f); };
  // Enough rows to fill the screen (and reach the remembered place) now, the rest straight after.
  $('#list').replaceChildren();
  let at = Math.min(rows.length, Math.ceil(((spots.get(cwd) || 0) + 2 * innerHeight) / h) * cols);
  add(rows.slice(0, at));
  const more = () => { if (at >= rows.length) return; add(rows.slice(at, at += 250)); drawT = setTimeout(more, 16); };
  drawT = setTimeout(more, 60);
  fillTo = i => { if (i >= at) { add(rows.slice(at, i + 60)); at = i + 60; } };
  $('#empty').hidden = listing.length > 0;
  $('#none').hidden = !(listing.length && !rows.length);
}
$('#filter').oninput = draw;

/* ---------- list or icons, with or without previews ---------- */
const look = { grid: false, previews: true, sort: 'name' };
try { Object.assign(look, JSON.parse(localStorage.getItem('hv-look') || '{}')); } catch (e) {}
function setLook(change) {
  Object.assign(look, change);
  try { localStorage.setItem('hv-look', JSON.stringify(look)); } catch (e) {}
  $('#asList').setAttribute('aria-pressed', !look.grid); $('#asGrid').setAttribute('aria-pressed', look.grid);
  $('#asPrev').setAttribute('aria-pressed', look.previews);
  const s = SORTS[look.sort] || SORTS.name; $('#sort').textContent = s[0] + ' ▾'; $('#sort').setAttribute('aria-label', 'Sort by: ' + s[0]);
}
$('#sort').onclick = async () => {
  const c = await sheet('Sort by', '', Object.entries(SORTS).map(([k, s]) => ({ label: s[0] + (k === look.sort ? ' ✓' : ''), note: s[1], value: k })));
  if (!c) return; setLook({ sort: c }); listing.sort(order()); draw(); $('#scroll').scrollTop = 0;
};
$('#asList').onclick = () => { setLook({ grid: false }); spots.delete(cwd); draw(); };
$('#asGrid').onclick = () => { setLook({ grid: true }); spots.delete(cwd); draw(); };
$('#asPrev').onclick = () => { setLook({ previews: !look.previews }); draw(); };

/* Previews load only for rows on screen and are dropped again when they scroll away. */
let seen = null, playing = null, resting = false;
/* While a game is open the thumbnails let go of their memory; the rows themselves stay put. */
function pausePreviews(on) {
  resting = on; if (!seen) return;
  if (on) { seen.disconnect(); for (const [box, w] of wants) { w.on = false; clearPreview(box); } jobs.length = 0; for (const w of wants.values()) w.queued = false; }
  else for (const box of wants.keys()) seen.observe(box);
}
const wants = new Map(), jobs = [], noThumb = new Set(); let busy = 0;
function resetPreviews() {
  stopInline(); if (seen) seen.disconnect();
  for (const box of wants.keys()) clearPreview(box);
  wants.clear(); jobs.length = 0;
  seen = new IntersectionObserver(es => { for (const e of es) {
    const w = wants.get(e.target); if (!w) continue;
    w.on = e.isIntersecting;
    if (w.on) { if (!w.url && !w.queued) { w.queued = true; jobs.push(e.target); nextJob(); } }
    else { if (playing && playing.box === e.target) stopInline(); clearPreview(e.target); }
  } }, { root: $('#scroll'), rootMargin: '250px' });
}
function watchPreview(box, n) {
  wants.set(box, { n, on: false, url: null, queued: false });
  if (mediaKind(n.name) === 'video') {
    const p = document.createElement('button');
    p.className = 'play'; p.textContent = '▶︎'; p.setAttribute('aria-label', 'Play ' + n.name + ' here');
    p.onclick = e => { e.stopPropagation(); playInline(box, n).catch(fail); };
    box.closest('li').append(p);
  }
  if (!resting) seen.observe(box);
}
function clearPreview(box) {
  const w = wants.get(box); if (!w || !w.url) return;
  const img = box.querySelector('img'); if (img) img.remove();
  URL.revokeObjectURL(w.url); w.url = null; box.classList.remove('has');
}
async function nextJob() {
  if (busy >= 2 || !jobs.length) return;
  const box = jobs.shift(), w = wants.get(box);
  if (!w) return nextJob();
  w.queued = false;
  if (!w.on) return nextJob();
  busy++;
  try {
    const b = await previewBlob(w.n);
    if (b && w.on && wants.get(box) === w && !w.url) {
      w.url = URL.createObjectURL(b);
      const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = w.url;
      box.append(img); box.classList.add('has');
    }
  } catch (e) { noThumb.add(w.n.id + w.n.mtime); }
  busy--; nextJob();
}
async function animated(n, blob) {
  if (ext(n.name) === 'gif') return true;
  if (ext(n.name) !== 'webp') return false;
  const h = new Uint8Array(await blob.slice(0, 21).arrayBuffer());
  return String.fromCharCode(...h.slice(12, 16)) === 'VP8X' && !!(h[20] & 2);
}
async function previewBlob(n) {
  if (noThumb.has(n.id + n.mtime)) return null;
  const old = await tx('meta', 'readonly', m => req(m.get('thumb:' + n.id)));
  if (old && old.m === n.mtime) return old.b;
  const raw = await getBlob(n.id), blob = raw.type === n.type ? raw : new Blob([raw], { type: n.type });
  const isVideo = mediaKind(n.name) === 'video';
  if (!isVideo && (n.size < 60000 || (n.size < 8 * 1048576 && await animated(n, blob)))) return blob; // moving pictures keep moving
  const url = URL.createObjectURL(blob);
  let el;
  try {
    if (isVideo) el = await videoFrame(url);
    else { el = new Image(); el.src = url; await el.decode(); }
    const w = el.videoWidth || el.naturalWidth, h = el.videoHeight || el.naturalHeight, k = Math.min(1, 320 / Math.min(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.min(960, w * k)); c.height = Math.max(1, Math.min(960, h * k));
    c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
    const b = await new Promise(ok => c.toBlob(ok, 'image/webp', .8));
    if (!b) throw Error('no preview');
    setMeta('thumb:' + n.id, { m: n.mtime, b }).catch(() => {});
    return b;
  } finally { if (isVideo && el) { el.removeAttribute('src'); el.load(); } URL.revokeObjectURL(url); }
}
function videoFrame(url) {
  return new Promise((ok, no) => {
    const v = document.createElement('video');
    const t = setTimeout(() => no(Error('slow')), 6000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onerror = () => { clearTimeout(t); no(Error('video')); };
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 0) / 4) || .01; };
    v.onseeked = () => { clearTimeout(t); ok(v); };
    v.src = url; v.load();
  });
}
/* Plays a video inside its own row or tile. */
function stopInline() { if (!playing) return; const p = playing; playing = null; p.v.pause(); p.v.remove(); URL.revokeObjectURL(p.url); p.box.classList.remove('live'); p.li.classList.remove('playing'); p.li.querySelector('.play').textContent = '▶︎'; }
async function playInline(box, n) {
  const same = playing && playing.box === box; stopInline(); if (same) return;
  const li = box.closest('li'), v = document.createElement('video');
  v.playsInline = true; loopVideo(v, n.type);
  playing = { box, li, v, url: '' };
  const raw = await getBlob(n.id);
  if (!playing || playing.v !== v) return;
  playing.url = v.src = URL.createObjectURL(raw.type === n.type ? raw : new Blob([raw], { type: n.type }));
  box.append(v); box.classList.add('live'); li.classList.add('playing'); li.querySelector('.play').textContent = '■';
  v.onerror = () => { if (playing && playing.v === v) { stopInline(); toast('This iPhone cannot play this video.'); } };
  try { await v.play(); } catch (e) { if (e.name === 'NotAllowedError') { v.muted = true; await v.play(); } else if (e.name !== 'AbortError' && e.name !== 'NotSupportedError') throw e; }
}
async function openNode(n) {
  if (n.kind === 'folder') return openFolder(n.id);
  if (mediaKind(n.name)) return openMedia(n);
  if (!isHtml(n.name)) return openCode(n);
  const c = await sheet(n.name, size(n.size), [
    { label: 'Open in viewer', note: 'Runs the page straight away without loading its code', value: 'view' },
    { label: 'View or edit code', value: 'code' }]);
  if (c === 'view') return openTab(n);
  if (c === 'code') return openCode(n);
}
async function nodeMenu(n) {
  const file = n.kind === 'file', html = file && isHtml(n.name);
  const c = await sheet(n.name, file ? size(n.size) : `${size(info(n).size)} · ${count(info(n).files)}`, [
    ...(html || !file ? [{ label: html ? 'Export game' : 'Export folder', note: 'As a ZIP, with or without saves', value: 'export' }] : []),
    ...(file ? [{ label: html ? 'Share just this file' : 'Export or share', value: 'share' }, { label: 'Replace with a new version', note: html ? 'Keeps your game saves' : '', value: 'replace' }] : []),
    ...(file && !html ? [{ label: 'Open as text', value: 'code' }] : []),
    ...(html ? [{ label: 'Game saves', note: 'Back up, restore or clear', value: 'saves' }] : []),
    { label: 'Rename', value: 'rename' }, { label: 'Move', value: 'move' },
    { label: 'Delete', danger: true, value: 'del' }]);
  if (c === 'share') { await shareNode(n); return; }
  if (c === 'export') return exportGame(n);
  if (c === 'code') return openCode(n);
  if (c === 'saves') return savesMenu(n);
  if (c === 'replace') {
    const [f] = await pick(); if (!f) return;
    await writeFile(n.parent, n.name, f); dropFrame(n.id); toast('Replaced ' + n.name);
  }
  if (c === 'rename') {
    let name = prompt('New name', n.name); if (!name || name === n.name) return;
    name = name.replaceAll('/', '-').trim();
    if (await childNamed(n.parent, name)) return toast('That name is already used here.');
    await putNode({ ...n, name, ...(file ? { type: mime(name) } : {}) });
    await refreshTabs(true);
  }
  if (c === 'move') await moveNode(n);
  if (c === 'del') {
    if (!await askDelete(n)) return;
  }
  await openFolder(cwd);
  if (state.view === 'storage') await openStorage();
}
async function shareNode(n) {
  const blob = await getBlob(n.id);
  sheet(n.name, size(n.size), [{ label: 'Save to Files or share', run: () => give(blob, n.name).then(ok => ok && sheetDone && sheetDone()) }]);
}
async function moveNode(n) {
  await measure(); const all = allNodes;
  const kids = new Map(); all.forEach(x => { if (x.kind === 'folder') kids.set(x.parent, [...(kids.get(x.parent) || []), x]); });
  const opts = n.parent === 'root' ? [] : [{ label: 'Files (top level)', value: 'root' }];
  (function walk(p, pre) { for (const f of (kids.get(p) || []).sort(byName)) { if (f.id === n.id) continue; if (f.id !== n.parent) opts.push({ label: pre + f.name, value: f.id }); walk(f.id, pre + f.name + ' / '); } })('root', '');
  if (!opts.length) return toast('Make another folder first.');
  const to = await sheet('Move ' + n.name, 'Keep a game’s HTML file next to its image and video folders.', opts);
  if (!to) return;
  await putNode({ ...n, parent: to, name: await freeName(to, n.name) });
  await refreshTabs(true);
}
const saveRange = (id, area) => IDBKeyRange.bound([id, area], [id, area, []]);
async function hasSaves(id) {
  const n = await tx('kv', 'readonly', k => Promise.all(['ls', 'ck'].map(a => req(k.count(saveRange(id, a))))));
  if (n[0] + n[1]) return true;
  return !!indexedDB.databases && (await indexedDB.databases()).some(d => d.name.startsWith('g:' + id + ':'));
}
async function filesIn(n) { return n.kind === 'file' ? [n] : (await Promise.all((await children(n.id)).map(filesIn))).flat(); }
/* Deleting a game can leave its saves behind, ready for when the game is imported again. */
async function askDelete(n) {
  await measure();
  const s = info(n), withSaves = [];
  for (const f of await filesIn(n)) if (isHtml(f.name) && await hasSaves(f.id)) withSaves.push(f);
  let keep = false;
  if (withSaves.length) {
    const c = await sheet(`Delete ${n.name}?`, `Frees ${size(s.size)}. This cannot be undone.`, [
      { label: 'Delete, but keep the saves', note: 'Saves and cookies stay in the app. You can use them if you import the game again', value: 'keep' },
      { label: 'Delete everything', note: 'Removes the saves and cookies too', danger: true, value: 'all' }]);
    if (!c) return false; keep = c === 'keep';
  } else if (!confirm(`Delete “${n.name}”${n.kind === 'file' ? '' : ' and everything in it'}? This frees ${size(s.size)} and cannot be undone.`)) return false;
  toast('Deleting…', 0);
  if (keep) for (const f of withSaves) {
    dropFrame(f.id);
    await tx('kv', 'readwrite', k => { k.delete(saveRange(f.id, 'ss')); });
    await setMeta('kept:' + f.id, { id: f.id, name: f.name, folder: (await pathOf(f)).slice(0, -1).join(' / '), at: Date.now() });
  }
  await removeNode(n, new Set(keep ? withSaves.map(f => f.id) : []));
  await refreshTabs(false); toast('Freed ' + size(s.size) + (keep ? '. Saves kept' : ''));
  return true;
}
const keptSaves = async () => (await tx('meta', 'readonly', m => req(m.getAll(IDBKeyRange.bound('kept:', 'kept:\uffff'))))).sort((a, b) => b.at - a.at);
const keptLabel = k => (k.folder ? k.folder + ' / ' : '') + k.name;
/* Gives an imported file the identity of the deleted one, so all of its saves belong to it again. */
async function adopt(node, k) {
  dropFrame(node.id); stores.delete(node.id); stores.delete(k.id); let moved;
  await nodeTx(['nodes', 'blobs', 'kv', 'meta'], async (n, b, kv, m) => {
    const now = await req(n.get(node.id)), blob = await req(b.get(node.id));
    n.delete(node.id); b.delete(node.id); kv.delete(IDBKeyRange.bound([node.id], [node.id, []]));
    n.put(moved = { ...now, id: k.id }); b.put(blob, k.id); m.delete('kept:' + k.id);
  }, () => { memDel(node.id); memPut(moved); });
  await dropGameDBs(node.id);
  for (const t of state.tabs) if (t.id === node.id) t.id = k.id;
  if (state.active === node.id) state.active = k.id;
  await refreshTabs(false);
}
async function offerKept(added) {
  for (const n of added) {
    if (!isHtml(n.name)) continue;
    const match = (await keptSaves()).filter(k => k.name.toLowerCase() === n.name.toLowerCase());
    if (!match.length) continue;
    const k = await sheet('Use the saves you kept?', `For ${n.name}, which you just imported.`, [
      ...match.map(x => ({ label: 'Use saves from ' + keptLabel(x), note: 'Kept ' + new Date(x.at).toLocaleDateString(), value: x })), { label: 'Start fresh', note: 'The kept saves stay under Storage', value: null }]);
    if (k) { await adopt(n, k); toast('Your saves are back'); }
  }
}
async function removeNode(n, keep = new Set()) {
  if (n.kind === 'folder') for (const c of await children(n.id)) await removeNode(c, keep);
  dropFrame(n.id); const kept = keep.has(n.id);
  await nodeTx(['nodes', 'blobs', 'kv'], (a, b, k) => { a.delete(n.id); b.delete(n.id); if (!kept) k.delete(IDBKeyRange.bound([n.id], [n.id, []])); }, () => memDel(n.id));
  if (n.kind === 'file') await tx('meta', 'readwrite', m => { m.delete('thumb:' + n.id); });
  if (n.kind === 'file' && isHtml(n.name)) { stores.delete(n.id); if (!kept) await dropGameDBs(n.id); }
}
async function dropGameDBs(id) {
  if (!indexedDB.databases) return;
  for (const d of await indexedDB.databases()) if (d.name.startsWith('g:' + id + ':')) indexedDB.deleteDatabase(d.name);
}

/* ---------- importing ---------- */
$('#add').onclick = async () => {
  const c = await sheet('Add to ' + $('#folderName').textContent, '', [
    { label: 'Import files or a ZIP', note: 'ZIPs are unpacked with their folders', run: () => { const p = pick({ multiple: true }); sheetDone(); p.then(f => importFiles(f)).catch(fail); } },
    ...('webkitdirectory' in HTMLInputElement.prototype ? [{ label: 'Import a folder', note: 'Needs iOS 18.4 or later. Otherwise use a ZIP', run: () => { const p = pick({ folder: true }); sheetDone(); p.then(f => importFiles(f)).catch(fail); } }] : []),
    { label: 'New folder', value: 'folder' }, { label: 'New HTML file', value: 'html' }]);
  try {
    if (c === 'folder') { const name = prompt('Folder name'); if (name && name.trim()) { await ensureFolder(cwd, await freeName(cwd, name.trim().replaceAll('/', '-'))); await openFolder(cwd); } }
    if (c === 'html') {
      let name = prompt('File name', 'page.html'); if (!name) return;
      name = name.trim().replaceAll('/', '-'); if (!isHtml(name)) name += '.html';
      const n = await writeFile(cwd, await freeName(cwd, name), new Blob(['<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>New page</title>\n</head>\n<body>\n\n</body>\n</html>\n']));
      await openFolder(cwd); await openCode(n, true);
    }
  } catch (e) { fail(e); }
};
$('#emptyAdd').onclick = () => $('#add').click();

async function importFiles(files) {
  if (!files.length) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const target = cwd, cache = new Map();
  const folderFor = async parts => {
    let id = target, key = '';
    for (const p of parts) { key += '/' + p; if (!cache.has(key)) { const f = await ensureFolder(id, p); if (f.kind !== 'folder') throw Error(`“${p}” is a file, not a folder`); cache.set(key, f.id); } id = cache.get(key); }
    return id;
  };
  const loose = files.filter(f => !f.webkitRelativePath && ext(f.name) !== 'zip');
  const here = new Set((await children(target)).map(n => n.name));
  const clash = loose.filter(f => here.has(f.name));
  let keep = false;
  if (clash.length) {
    const c = await sheet(clash.length === 1 ? `${clash[0].name} already exists` : `${clash.length} files already exist`, '', [{ label: 'Replace', note: 'Game saves are kept', value: 'r' }, { label: 'Keep both', value: 'k' }]);
    if (!c) return; keep = c === 'k';
  }
  await measure();
  let done = 0; const before = new Set(allNodes.map(n => n.id)), added = [];
  const got = n => { dropFrame(n.id); if (!before.has(n.id)) added.push(n); step(); };
  const step = () => { if (++done % 20 === 0) toast(`Importing… ${done} files`, 0); };
  toast('Importing…', 0);
  try {
    for (const f of files) {
      if (f.webkitRelativePath) {
        const parts = f.webkitRelativePath.split('/'), name = parts.pop();
        if (name === '.DS_Store') continue;
        got(await writeFile(await folderFor(parts), name, f));
      } else if (ext(f.name) === 'zip') {
        await importZip(f, folderFor, got);
      } else {
        got(await writeFile(target, keep ? await freeName(target, f.name) : f.name, f));
      }
    }
    toast(done === 1 ? 'Added 1 file' : `Added ${done} files`);
  } catch (e) { fail(e); }
  await openFolder(cwd);
  try { const done = await offerZipSaves(added); await offerKept(added.filter(n => !done.has(n.id))); } catch (e) { fail(e); }
  await openFolder(cwd);
}
async function importZip(file, folderFor, got) {
  const read = async (a, b) => new DataView(await file.slice(a, b).arrayBuffer());
  const tailAt = Math.max(0, file.size - 65557), tail = await read(tailAt, file.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw Error(file.name + ' is not a readable ZIP');
  const count = tail.getUint16(e + 10, true), dirSize = tail.getUint32(e + 12, true), dirAt = tail.getUint32(e + 16, true);
  if (count === 0xffff || dirAt === 0xffffffff) throw Error('This ZIP is too large. Unzip it in the Files app and import the folder');
  const dir = await read(dirAt, dirAt + dirSize), items = [];
  for (let p = 0, i = 0; i < count; i++) {
    const flags = dir.getUint16(p + 8, true), nl = dir.getUint16(p + 28, true), xl = dir.getUint16(p + 30, true), cl = dir.getUint16(p + 32, true);
    const nameBytes = new Uint8Array(dir.buffer, p + 46, nl);
    let name; try { name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes); } catch (_) { name = new TextDecoder('latin1').decode(nameBytes); }
    items.push({ flags, method: dir.getUint16(p + 10, true), csize: dir.getUint32(p + 20, true), usize: dir.getUint32(p + 24, true), at: dir.getUint32(p + 42, true), parts: name.replaceAll('\\', '/').split('/').filter(x => x && x !== '.' && x !== '..'), isDir: /[\\/]$/.test(name) });
    p += 46 + nl + xl + cl;
  }
  const good = items.filter(x => !x.isDir && x.parts.length && x.parts[0] !== '__MACOSX' && x.parts.at(-1) !== '.DS_Store');
  const tops = new Set(good.map(x => (x.parts.length > 1 ? x.parts[0] : '')));
  const wrap = good.length > 1 && (tops.size > 1 || tops.has('')) ? [file.name.replace(/\.zip$/i, '')] : [];
  for (const x of good) {
    if (x.flags & 1) throw Error('This ZIP has a password. Unzip it in the Files app first');
    const h = await read(x.at, x.at + 30), s = x.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    let blob = file.slice(s, s + x.csize);
    if (x.method === 8) blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    else if (x.method !== 0) throw Error('This ZIP uses an unsupported format. Unzip it in the Files app first');
    if (blob.size !== x.usize) throw Error(x.parts.at(-1) + ' in the ZIP is damaged');
    const name = x.parts.at(-1), parts = [...wrap, ...x.parts.slice(0, -1)];
    got(await writeFile(await folderFor(parts), name, x.method === 0 ? new Blob([await blob.arrayBuffer()]) : blob));
  }
}

/* ---------- exporting ---------- */
const backupBlob = (n, s, path) => new Blob([JSON.stringify({ app: 'html-viewer', file: n.name, ...(path ? { path } : {}), date: new Date().toISOString(), ls: [...s.ls], ck: [...s.ck] })]);
const safeName = t => t.replace(/[\/\\:*?"<>|\x00-\x1f]/g, '-').trim();

/* SugarCube up to 2.36 unpacks saves with lz-string 1.3.3, which needs whole 16-bit units.
   lz-string's current compressToBase64 can end on half a unit, which those games reject now and then. */
function packSave(text) {
  const c = LZString.compress(text); let bin = '';
  for (let i = 0; i < c.length; i++) { const u = c.charCodeAt(i); bin += String.fromCharCode(u >> 8, u & 255); }
  return btoa(bin);
}

/* Turns SugarCube's stored slots into the .save files its own "Load from Disk" button reads.
   Up to 2.36 every slot sits in one "saves" item; from 2.37 each slot has an "info" and a "data" item. */
function sugarSaves(ls) {
  const read = v => { for (const f of [x => x, x => LZString.decompressFromUTF16(x)]) try { const o = JSON.parse(f(v)); if (o && typeof o === 'object') return o; } catch (e) {} return null; };
  const out = [], put = (kind, i, save) => {
    if (!save || !save.state || !save.id) return;
    const label = kind === 'auto' ? 'autosave' + (i ? ' ' + (i + 1) : '') : 'slot ' + (i + 1), title = save.desc || save.title || '';
    out.push({ name: safeName(label + (title ? ' - ' + String(title).slice(0, 50) : '')) + '.save', blob: new Blob([packSave(JSON.stringify(save))]), date: save.date });
  };
  for (const [k, v] of ls) {
    const m = /\.save\.(slot|auto)\.info:(\d+)$/.exec(k);
    if (m) {
      const info = read(v), data = ls.has(k.replace('.info:', '.data:')) && read(ls.get(k.replace('.info:', '.data:')));
      if (info && data) put(m[1], +m[2], { ...info, type: 3, ...data });
    } else if (/\.saves$/.test(k)) {
      const o = read(v);
      if (o && Array.isArray(o.slots)) { put('auto', 0, o.autosave); o.slots.forEach((s, i) => put('slot', i, s)); }
    }
  }
  return out;
}

const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
/* files: [{path, blob, date}]. Contents are stored as they are: game media is already compressed. */
async function makeZip(files, progress) {
  const total = files.reduce((a, f) => a + f.blob.size + f.path.length * 6 + 100, 0);
  if (total > 4e9 || files.length > 65000) throw Error('this is too big for one ZIP. Export its folders one at a time');
  const parts = [], dir = []; let at = 0, read = 0;
  for (const f of files) {
    let c = -1;
    for (let p = 0; p < f.blob.size; p += 4194304) {
      const b = new Uint8Array(await f.blob.slice(p, p + 4194304).arrayBuffer());
      for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
      read += b.length; progress(read);
    }
    const name = new TextEncoder().encode(f.path), d = new Date(f.date || Date.now());
    const h = new DataView(new ArrayBuffer(26));
    h.setUint16(0, 20, true); h.setUint16(2, 0x800, true); h.setUint16(4, 0, true);
    h.setUint16(6, d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, true);
    h.setUint16(8, Math.max(0, d.getFullYear() - 1980) << 9 | d.getMonth() + 1 << 5 | d.getDate(), true);
    h.setUint32(10, (c ^ -1) >>> 0, true); h.setUint32(14, f.blob.size, true); h.setUint32(18, f.blob.size, true); h.setUint16(22, name.length, true);
    parts.push(new Uint8Array([80, 75, 3, 4]), h.buffer, name, f.blob);
    const t = new DataView(new ArrayBuffer(14)); t.setUint32(10, at, true);
    dir.push(new Uint8Array([80, 75, 1, 2, 20, 0]), h.buffer, t.buffer, name);
    at += 30 + name.length + f.blob.size;
  }
  const size = dir.reduce((a, x) => a + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  return new Blob([...parts, ...dir, e.buffer], { type: 'application/zip' });
}

const SAVE_DIR = 'Exported saves', BACKUP = '.viewer-saves.json';
async function walk(n, path) { return n.kind === 'file' ? [{ node: n, path }] : (await Promise.all((await children(n.id)).map(c => walk(c, path ? path + '/' + c.name : c.name)))).flat(); }
function option(label, note, on, off) {
  const l = document.createElement('label'), t = document.createElement('span'), s = document.createElement('small'), i = document.createElement('input');
  l.className = 'opt' + (off ? ' off' : ''); i.type = 'checkbox'; i.setAttribute('switch', ''); i.checked = on && !off; i.disabled = !!off;
  s.textContent = note; t.append(label, s); l.append(t, i); return { el: l, get on() { return i.checked; } };
}
async function exportGame(n) {
  toast('Looking for saves…', 0);
  await measure();
  const html = n.kind === 'file', folder = html ? (n.parent === 'root' ? null : await getNode(n.parent)) : n;
  const all = folder ? await walk(folder, '') : [{ node: n, path: n.name }];
  const found = []; let nSaves = 0, ownDB = false;
  const dbs = indexedDB.databases ? await indexedDB.databases() : [];
  for (const f of all) {
    if (!isHtml(f.node.name) || (html && f.node.id !== n.id)) continue;
    if (dbs.some(d => d.name.startsWith('g:' + f.node.id + ':'))) ownDB = true;
    const had = stores.has(f.node.id), s = await loadStore(f.node);
    if (s.ls.size || s.ck.size) { const saves = sugarSaves(s.ls); nSaves += saves.length; found.push({ ...f, saves, backup: backupBlob(f.node, s, f.path) }); }
    if (!had) stores.delete(f.node.id);
  }
  $('#toast').classList.remove('on');
  const title = html ? n.name.replace(/\.[^.]+$/, '') : n.name;
  const others = html && all.length > 1;
  const oGame = option(html ? 'Game file' : 'All files in the folder', html ? size(n.size) : `${size(info(n).size)} · ${count(all.length)}`, true);
  const oRest = others && option('Everything else in its folder', `${folder.name}: images, videos and other files, ${size(info(folder).size - n.size)}`, true);
  const oSave = option('Saves the game can load (.save)', nSaves ? `${nSaves} SugarCube ${nSaves === 1 ? 'save' : 'saves'}. Works with the game’s own Load button, here or on a computer` : 'No SugarCube saves found', true, !nSaves);
  const oJson = option('Viewer backup (.json)', found.length ? 'All saves, settings and cookies, for restoring in this app' : 'Nothing saved yet', true, !found.length);
  const go = await sheet('Export ' + title, ownDB ? 'This game also keeps data in its own database, which can’t be exported here. Use the game’s own save-to-file button for that.' : 'Choose what goes in the ZIP.', [
    { el: oGame.el }, ...(oRest ? [{ el: oRest.el }] : []), { el: oSave.el }, { el: oJson.el }, { label: 'Create ZIP', main: true, value: true }]);
  if (!go) return;
  const top = safeName(folder && (!html || (oRest && oRest.on)) ? folder.name : title), pick = [];
  if (oGame.on || (oRest && oRest.on)) for (const f of all) { const it = html && f.node.id === n.id ? oGame.on : html ? oRest.on : oGame.on; if (it) pick.push({ path: `${top}/${f.path}`, blob: await getBlob(f.node.id), date: f.node.mtime }); }
  const used = new Set(pick.map(p => p.path.toLowerCase()));
  const add = (path, blob, date) => { let p = path; for (let i = 2; used.has(p.toLowerCase()); i++) p = path.replace(/(\.[^./]+)$/, ` ${i}$1`); used.add(p.toLowerCase()); pick.push({ path: p, blob, date }); };
  for (const f of found) {
    const base = safeName(f.path.replace(/\.[^.]+$/, '').replaceAll('/', ' - ')), dir = `${top}/${SAVE_DIR}/`;
    if (oSave.on) for (const s of f.saves) add(`${dir}${found.length > 1 ? base + '/' : ''}${s.name}`, s.blob, s.date);
    if (oJson.on) {
      const path = dir + base + BACKUP, old = pick.find(p => p.path.toLowerCase() === path.toLowerCase());
      if (old) { pick.splice(pick.indexOf(old), 1); used.delete(path.toLowerCase()); } // an earlier export's backup: the new one takes its name
      add(path, f.backup);
      if (old) add(dir + base + ' older backup.json', old.blob, old.date);
    }
  }
  if (!pick.length) return toast('Nothing was selected to export.');
  const total = pick.reduce((a, p) => a + p.blob.size, 0) || 1; let shown = -1;
  toast('Preparing ZIP…', 0);
  const zip = await makeZip(pick, r => { const p = Math.floor(r / total * 20) * 5; if (p !== shown) { shown = p; toast(`Preparing ZIP… ${p}%`, 0); } });
  $('#toast').classList.remove('on');
  const name = (oGame.on || (oRest && oRest.on) ? top : top + ' saves') + '.zip';
  sheet(name + ' is ready', `${size(zip.size)} · ${count(pick.length)}` + (zip.size > 1e9 ? '. Large exports may fail if your iPhone is low on space.' : ''), [
    { label: 'Save to Files or share', main: true, run: () => give(zip, name).then(ok => ok && sheetDone && sheetDone()).catch(fail) }]);
}

/* An imported ZIP that holds a viewer backup can put its saves straight back. */
async function offerZipSaves(added) {
  const done = new Set();
  for (const b of added) {
    if (!b.name.endsWith(BACKUP)) continue;
    const dir = await getNode(b.parent); if (!dir || dir.name !== SAVE_DIR) continue;
    let d; try { d = JSON.parse(await (await getBlob(b.id)).text()); } catch (e) { continue; }
    if (!d || d.app !== 'html-viewer' || !d.path) continue;
    let node = { id: dir.parent }; for (const p of d.path.split('/')) node = node && await childNamed(node.id, p);
    if (!node || !added.some(a => a.id === node.id)) continue;
    if (!await sheet('Restore the saves in this ZIP?', `For ${node.name}, backed up ${new Date(d.date).toLocaleString()}.`, [{ label: 'Restore saves', value: true }, { label: 'Not now', note: 'The backup stays in the “' + SAVE_DIR + '” folder', value: false }])) continue;
    const s = await loadStore(node);
    for (const a of ['ls', 'ck']) for (const [k, v] of d[a]) { s[a].set(k, v); HV.put(node.id, a, k, v); }
    dropFrame(node.id); done.add(node.id); toast('Saves restored');
  }
  return done;
}

/* ---------- game storage ---------- */
const stores = new Map();   // file id -> {ls, ss, ck, dark}
async function loadStore(node) {
  let s = stores.get(node.id);
  if (!s) {
    s = { ls: new Map(), ss: new Map(), ck: new Map() };
    const range = IDBKeyRange.bound([node.id], [node.id, []]);
    const [k, v] = await tx('kv', 'readonly', kv => Promise.all([req(kv.getAllKeys(range)), req(kv.getAll(range))]));
    k.forEach((key, i) => s[key[1]].set(key[2], v[i]));
    if (stores.has(node.id)) return stores.get(node.id);
    stores.set(node.id, s);
  }
  s.dark = !!node.dark; s.inline = !node.fullVideo; s.zoom = node.zoom || 1; s.mute = !!node.mute; s.volume = node.volume ?? 1;
  return s;
}
let pending = new Map(), queued = false, retries = 0;
async function flush() {
  queued = false;
  const batch = pending; pending = new Map();
  if (!batch.size) return;
  try {
    await tx('kv', 'readwrite', kv => { for (const { key, value } of batch.values()) value === null ? kv.delete(key) : kv.put(value, key); });
    retries = 0;
  } catch (e) {
    for (const [k, v] of batch) if (!pending.has(k)) pending.set(k, v);
    if (retries++ < 5) setTimeout(flush, 500 * retries);
    if (retries === 2 || e.name === 'QuotaExceededError') toast('Your last save could not be stored on this iPhone. Save to a file to be safe.', 8000);
  }
}
document.addEventListener('visibilitychange', () => { if (pending.size) flush(); });
window.HV = {
  attach: id => stores.get(id),
  put(id, area, k, value) {
    pending.set(JSON.stringify([id, area, k]), { key: [id, area, k], value });
    if (!queued) { queued = true; queueMicrotask(flush); }
  },
  toast, restart, guardLoop,
  gestures: (w, id) => gestures(w, id),
  download(id, name, data) {
    name = String(name).replace(/[\/\\:]/g, '-');
    const blob = new Blob([data]);
    sheet('Save ' + name, size(blob.size), [
      { label: 'Save to Files or share', run: () => give(blob, name).then(ok => { if (ok && sheetDone) sheetDone(); }).catch(fail) },
      { label: 'Keep a copy in this app', note: 'Goes in the Saves folder', run: async () => {
        sheetDone();
        try { const f = await ensureFolder('root', 'Saves'); const n = await freeName(f.id, name); await writeFile(f.id, n, blob); toast('Kept in Saves as ' + n); } catch (e) { fail(e); }
      } }]);
  }
};
async function savesMenu(n) {
  const s = await loadStore(n);
  const bytes = [...s.ls].reduce((a, [k, v]) => a + k.length + v.length, 0);
  const kept = n.kept ? [] : await keptSaves();
  const c = await sheet('Saves for ' + n.name, `${s.ls.size + s.ck.size} stored items, ${size(bytes)}`, [
    { label: 'Back up saves to a file', run: () => {
      const data = backupBlob(n, s);
      give(data, n.name.replace(/\.[^.]+$/, '') + ' saves.json').then(ok => ok && sheetDone && sheetDone()).catch(fail);
    } },
    ...(kept.length ? [{ label: 'Use saves kept from a deleted game', note: 'Replaces this game’s current saves', value: 'kept' }] : []),
    ...(n.kept ? [] : [{ label: 'Restore from a backup', run: () => { const p = pick(); sheetDone(); p.then(async ([f]) => {
      if (!f) return;
      let d; try { d = JSON.parse(await f.text()); } catch (_) {}
      if (!d || d.app !== 'html-viewer') return toast('That is not a saves backup from this app.');
      await wipe(n.id);
      for (const a of ['ls', 'ck']) for (const [k, v] of d[a]) { s[a].set(k, v); HV.put(n.id, a, k, v); }
      dropFrame(n.id); if (state.view === 'viewer' && state.active === n.id) await activate(n.id);
      toast('Saves restored');
    }).catch(fail); } }]),
    { label: n.kept ? 'Delete these saves' : 'Clear saves', danger: true, value: 'clear' }]);
  if (c === 'kept') {
    const k = await sheet('Kept saves', 'Choose the saves to use for ' + n.name, kept.map(x => ({ label: keptLabel(x), note: 'Kept ' + new Date(x.at).toLocaleDateString(), value: x })));
    if (!k || !confirm(`Replace the current saves for ${n.name}?`)) return;
    await adopt(n, k); toast('Your saves are back');
    if (state.view === 'viewer') await activate(k.id); else await openFolder(cwd);
    return;
  }
  if (c === 'clear' && confirm('Delete all saves for this file? This cannot be undone.')) {
    dropFrame(n.id); await wipe(n.id); await dropGameDBs(n.id);
    if (n.kept) { await flush(); stores.delete(n.id); await tx('meta', 'readwrite', m => { m.delete('kept:' + n.id); }); toast('Saves deleted'); return; }
    if (state.view === 'viewer' && state.active === n.id) await activate(n.id);
    toast('Saves cleared');
  }
}
async function wipe(id) {
  const s = stores.get(id);
  for (const a of ['ls', 'ss', 'ck']) for (const k of [...s[a].keys()]) { s[a].delete(k); HV.put(id, a, k, null); }
}

/* ---------- viewer and tabs ---------- */
const frames = new Map();   // file id -> iframe, oldest first
const KEEP = 3;             // small pages kept running; older ones reopen where they left off
const BIG = 15 * 1048576;   // a large game runs alone, because iOS closes apps that use too much memory
function dropFrame(id) { const f = frames.get(id); if (f) { f.remove(); frames.delete(id); } }
async function openTab(n) {
  if (!state.tabs.some(t => t.id === n.id)) state.tabs.push(n);
  const now = await getNode(n.id); if (now) await putNode({ ...now, opened: Date.now() });
  await activate(n.id);
}
async function activate(id) {
  const n = await getNode(id);
  if (!n) { state.tabs = state.tabs.filter(t => t.id !== id); drawTabs(); return; }
  state.active = id; show('viewer'); drawTabs(); saveState();
  await loadStore(n);
  let f = frames.get(id);
  if (!f) {
    await navigator.serviceWorker.ready;
    const src = BASE + 'run/' + id + '/' + (await pathOf(n)).map(encodeURIComponent).join('/');
    if (state.active !== id || frames.has(id)) return;
    f = document.createElement('iframe');
    f.title = n.name; f.allow = 'fullscreen; autoplay; clipboard-write'; f.src = src;
    $('#stage').append(f);
  }
  frames.delete(id); frames.set(id, f);
  zoom(f, n.zoom || 1);
  for (const [k, x] of frames) {
    const on = k === id; x.classList.toggle('on', on);
    if (!on) try { x.contentDocument.querySelectorAll('video,audio').forEach(m => m.pause()); } catch (e) {}
  }
  f.dataset.size = n.size;
  const heavy = [...frames.values()].reduce((a, x) => a + +x.dataset.size, 0) > BIG;
  while (frames.size > (heavy ? 1 : KEEP)) dropFrame(frames.keys().next().value);
}
function zoom(f, z) {
  const out = Math.max(1, z);
  f.dataset.zoom = z; f.dataset.scale = out;
  f.style.width = f.style.height = 100 / out + '%'; f.style.transform = out === 1 ? '' : `scale(${out})`;
  try { if (f.contentWindow.__hvZoom) f.contentWindow.__hvZoom(z); } catch (e) {}
}
function drawTabs() {
  $('#tabs').replaceChildren(...state.tabs.map(t => {
    const d = document.createElement('div'), b = document.createElement('button'), x = document.createElement('button');
    d.className = 'tab' + (t.id === state.active ? ' on' : '');
    b.textContent = t.name.replace(/\.x?html?$/i, ''); b.onclick = () => (t.id === state.active && state.view === 'viewer' ? toTop() : activate(t.id).catch(fail));
    x.textContent = '×'; x.className = 'x'; x.setAttribute('aria-label', 'Close ' + t.name); x.onclick = () => closeTab(t.id).catch(fail);
    d.append(b, x); return d;
  }));
  const on = $('#tabs .on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const n = state.tabs.length;
  $('#openCount').textContent = n; $('#back').classList.toggle('some', n > 0);
  $('#back').setAttribute('aria-label', `HTML Viewer, ${n} open ${n === 1 ? 'tab' : 'tabs'}`);
}
async function closeTab(id) {
  const i = state.tabs.findIndex(t => t.id === id);
  state.tabs.splice(i, 1); dropFrame(id);
  const s = stores.get(id); if (s) for (const k of [...s.ss.keys()]) { s.ss.delete(k); HV.put(id, 'ss', k, null); }
  if (state.active === id) { const next = state.tabs[i] || state.tabs[i - 1]; state.active = next ? next.id : null; if (next) return activate(next.id); show('library'); await openFolder(cwd); }
  drawTabs(); saveState();
}
async function refreshTabs(reload) {
  state.tabs = (await Promise.all(state.tabs.map(t => getNode(t.id)))).filter(Boolean);
  if (!state.tabs.some(t => t.id === state.active)) state.active = state.tabs[0] ? state.tabs[0].id : null;
  if (reload) for (const id of [...frames.keys()]) dropFrame(id); // paths may have changed
  drawTabs(); saveState();
}
$('#toFiles').onclick = () => { show('library'); saveState(); openFolder(cwd).catch(fail); };
$('#back').onclick = () => {
  if (!state.tabs.length) return toast('No pages are open yet. Tap an HTML file to open one.');
  activate(state.active || state.tabs[0].id).catch(fail);
};
// First tap goes to the top of this folder; when already there, back to the top-level folder.
$('#dockFiles').onclick = () => {
  if ($('#scroll').scrollTop > 4) return toTop();
  if (cwd !== 'root') { spots.delete('root'); openFolder('root').catch(fail); }
};
$('#hideBar').onclick = () => document.body.classList.add('full');
$('#showBar').onclick = () => document.body.classList.remove('full');
$('#viewMenu').onclick = async () => {
  try {
    const id = state.active, n = await getNode(id); if (!n) return;
    const c = await sheet(n.name, '', [
      { el: soundRow(id) },
      { label: 'Reload', note: 'Games using normal browser storage carry on where they were', value: 'reload' },
      { label: 'Start again', note: 'Back to the title screen. Saves are kept', value: 'fresh' },
      { label: n.dark ? 'Turn off page darkening' : 'Darken this page', value: 'dark' },
      { label: n.fullVideo ? 'Play videos in the page' : 'Play videos full screen', note: n.fullVideo ? 'Now: full screen' : 'Now: in the page', value: 'video' },
      { label: 'Page size', note: Math.round((+frames.get(id)?.dataset.zoom || n.zoom || 1) * 100) + '%', value: 'zoom' },
      { label: 'View or edit code', value: 'code' }, { label: 'Game saves', value: 'saves' }, { label: 'Export game', note: 'As a ZIP, with or without saves', value: 'export' }]);
    if (c === 'export') await exportGame(n);
    if (c === 'reload') { dropFrame(id); await activate(id); }
    if (c === 'fresh') { dropFrame(id); const s = stores.get(id); for (const k of [...s.ss.keys()]) { s.ss.delete(k); HV.put(id, 'ss', k, null); } await activate(id); }
    if (c === 'dark') { n.dark = !n.dark; await putNode(n); stores.get(id).dark = n.dark; frames.get(id).contentWindow.__hvDark(n.dark); }
    if (c === 'video') { n.fullVideo = !n.fullVideo; await putNode(n); stores.get(id).inline = !n.fullVideo; frames.get(id).contentWindow.__hvInline(!n.fullVideo); toast(n.fullVideo ? 'Videos will open full screen' : 'Videos will play in the page'); }
    if (c === 'zoom') { const z = await sheet('Page size', 'You can also pinch the page. Smaller sizes help with pages made for computers.', [.5, .67, .8, 1, 1.25, 1.5, 2, 3].map(v => ({ label: v * 100 + '%', value: v }))); if (z) setZoom(id, z); }
    if (c === 'code') await openCode(n);
    if (c === 'saves') await savesMenu(n);
  } catch (e) { fail(e); }
};

/* Mute button and volume slider for the open page. Changes apply while you drag. */
function soundRow(id) {
  const s = stores.get(id), row = document.createElement('div'), b = document.createElement('button'), r = document.createElement('input'), o = document.createElement('output');
  row.className = 'sound'; r.type = 'range'; r.min = 0; r.max = 100; r.step = 5; r.setAttribute('aria-label', 'Volume');
  const draw = () => { b.textContent = s.mute ? 'Unmute' : 'Mute'; b.setAttribute('aria-pressed', s.mute); r.value = s.mute ? 0 : Math.round(s.volume * 100); o.textContent = s.mute ? 'Muted' : r.value + '%'; };
  const push = () => { draw(); try { frames.get(id).contentWindow.__hvSound(); } catch (e) {} };
  const keep = async () => { try { const n = await getNode(id); if (n) await putNode({ ...n, mute: s.mute, volume: s.volume }); } catch (e) { fail(e); } };
  b.onclick = () => { s.mute = !s.mute; if (!s.mute && !s.volume) s.volume = 1; push(); keep(); };
  r.oninput = () => { const v = +r.value / 100; s.mute = v === 0; if (v) s.volume = v; push(); };
  r.onchange = keep;
  draw(); row.append(b, r, o); return row;
}

/* Safari's own looping freezes many WebM videos after the second play, so those are restarted by hand. */
function restart(v, reload) {
  if (reload) v.load(); else v.currentTime = 0;
  const p = v.play(); if (p) p.catch(() => {});
}
/* Safari doesn't always say that a video ended or got stuck. While a looping one plays, this checks that it
   still moves; if it has frozen at its start or end it is restarted, and reloaded if that was not enough. */
function guardLoop(v, wants) {
  let timer = 0, last = -1, still = 0, tries = 0;
  const stop = () => { clearInterval(timer); timer = 0; };
  v.addEventListener('playing', () => {
    if (timer) return; last = -1; still = 0;
    timer = setInterval(() => {
      if (!wants() || (v.paused && !v.ended)) return stop();
      if (document.hidden) { still = 0; return; }
      const t = v.currentTime;
      if (t !== last && !v.ended) { if (last >= 0 && t > .15) tries = 0; last = t; still = 0; return; }
      const edge = v.ended || t < .15 || (isFinite(v.duration) && v.duration - t < .4);
      if (!edge || ++still < (v.ended ? 2 : 6)) return;
      still = 0; last = -1; if (tries > 5) return stop(); // give up on a file that really cannot continue
      restart(v, tries++ > 0);
    }, 120);
  });
}
function loopVideo(v, type) {
  if (type === 'video/webm') v.addEventListener('ended', () => { if (v.isConnected) restart(v); }); else v.loop = true;
  guardLoop(v, () => v.isConnected);
}

/* ---------- media ---------- */
let mediaList = [], mediaAt = 0;
let ed = null;
const EDGE = 26;
const pic = { z: 1, x: 0, y: 0 };
const resetPic = () => { pic.z = 1; pic.x = pic.y = 0; };
const loaded = new Map();   // file id -> Promise of {el, url}; the current file and its neighbours
async function buildMedia(n) {
  const blob = await getBlob(n.id), k = mediaKind(n.name), el = document.createElement(k === 'image' ? 'img' : k);
  const url = URL.createObjectURL(blob.type === n.type ? blob : new Blob([blob], { type: n.type }));
  if (k === 'image') { el.alt = n.name; el.draggable = false; }
  else { el.controls = true; el.playsInline = true; if (k === 'video') loopVideo(el, n.type); el.preload = 'metadata'; }
  el.onerror = () => el.replaceWith(Object.assign(document.createElement('p'), { textContent: 'This iPhone cannot show this file type.' }));
  el.src = url;
  return { el, url };
}
const getMedia = n => { if (!loaded.has(n.id)) loaded.set(n.id, buildMedia(n)); return loaded.get(n.id); };
function trimMedia(keep) {
  for (const [id, p] of loaded) if (!keep.has(id)) { loaded.delete(id); p.then(x => { if (x.el.pause) x.el.pause(); URL.revokeObjectURL(x.url); }, () => {}); }
}
async function openMedia(n) {
  stopInline();
  mediaList = listing.filter(x => x.kind === 'file' && mediaKind(x.name));
  mediaAt = mediaList.findIndex(x => x.id === n.id); show('media'); await showMedia(0);
}
async function showMedia(dir) {
  const at = mediaAt, n = mediaList[at], near = [mediaList[at - 1], mediaList[at + 1]].filter(Boolean);
  trimMedia(new Set([n, ...near].map(x => x.id)));
  $('#mediaName').textContent = n.name; $('#mediaCount').textContent = `${at + 1} of ${mediaList.length}`;
  $('#prev').disabled = at === 0; $('#next').disabled = at === mediaList.length - 1;
  const { el } = await getMedia(n);
  if (at !== mediaAt || state.view !== 'media') return;
  const old = $('#slide').firstElementChild; if (old && old !== el && old.pause) old.pause();
  resetPic(); const slide = $('#slide'); slide.replaceChildren(el); el.style.transform = '';
  slide.style.transition = 'none'; slide.style.transform = `translateX(${dir * 60}%)`; slide.offsetWidth;
  slide.style.transition = ''; slide.style.transform = '';
  for (const x of near) if (mediaKind(x.name) === 'image') getMedia(x).catch(() => {});
}
function stepMedia(d) {
  const to = mediaAt + d; if (to < 0 || to >= mediaList.length) return false;
  $('#slide').querySelectorAll('video,audio').forEach(m => m.pause());
  mediaAt = to; showMedia(d).catch(fail); return true;
}
$('#prev').onclick = () => stepMedia(-1);
$('#next').onclick = () => stepMedia(1);
/* Swiped on to a file further down? Then the list moves just enough to show it. Otherwise it stays where it was. */
function reveal(id) {
  const i = listing.findIndex(n => n.id === id); if (i < 0) return;
  fillTo(i); const li = rowEls.get(id); if (!li) return;
  const a = $('#scroll').getBoundingClientRect(), b = li.getBoundingClientRect();
  if (b.bottom > a.top + 20 && b.top < a.bottom - 20) return;
  $('#scroll').scrollTop += b.top + b.height / 2 - (a.top + a.height / 2);
}
$('#mediaBack').onclick = () => {
  const cur = mediaList[mediaAt]; if (cur) reveal(cur.id);  $('#slide').replaceChildren(); trimMedia(new Set()); show('library'); };
$('#mediaShare').onclick = () => shareNode(mediaList[mediaAt]).catch(fail);
document.addEventListener('keydown', e => { if (state.view === 'media' && !e.target.closest('video,audio')) { if (e.key === 'ArrowLeft') stepMedia(-1); if (e.key === 'ArrowRight') stepMedia(1); } });
{ // swipe left or right; the bottom strip of a player stays free for its scrubber
  const box = $('#mediaBox'), slide = $('#slide'); let s = null;
  box.addEventListener('touchstart', e => {
    s = null; if (e.touches.length !== 1) { slide.style.transition = slide.style.transform = ''; return; }
    if (pic.z > 1 || e.touches[0].clientX < EDGE) return;
    const t = e.touches[0], m = e.target.closest('video,audio');
    if (m && (m.tagName === 'AUDIO' || t.clientY > m.getBoundingClientRect().bottom - 64)) return;
    s = { x: t.clientX, y: t.clientY, dx: 0, go: false };
  }, { passive: true });
  box.addEventListener('touchmove', e => {
    if (!s) return; const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
    if (!s.go) { if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; if (Math.abs(dy) > Math.abs(dx)) { s = null; return; } s.go = true; slide.style.transition = 'none'; }
    e.preventDefault(); s.dx = dx;
    const edge = (dx > 0 && mediaAt === 0) || (dx < 0 && mediaAt === mediaList.length - 1);
    slide.style.transform = `translateX(${edge ? dx / 4 : dx}px)`;
  }, { passive: false });
  const end = e => {
    if (!s || !s.go) { s = null; return; } const dx = s.dx; s = null; slide.style.transition = '';
    if (e.type === 'touchcancel' || Math.abs(dx) < 50 || !stepMedia(dx < 0 ? 1 : -1)) slide.style.transform = '';
  };
  box.addEventListener('touchend', end); box.addEventListener('touchcancel', end);
}

/* ---------- storage screen ---------- */
const KINDS = [['HTML pages', 'g1', n => isHtml(n.name)], ['Pictures', 'g2', n => mediaKind(n.name) === 'image'], ['Videos', 'g3', n => mediaKind(n.name) === 'video'], ['Audio', 'g4', n => mediaKind(n.name) === 'audio'], ['Other files', 'g5', () => true]];
const textSize = s => s.length * (/[^\x00-\xff]/.test(s) ? 2 : 1);
async function openStorage() {
  show('storage'); await measure();
  const saves = new Map(); let thumbs = 0;
  await tx('kv', 'readonly', k => new Promise((ok, no) => { const c = k.openCursor(); c.onerror = () => no(c.error); c.onsuccess = () => { const x = c.result; if (!x) return ok(); saves.set(x.key[0], (saves.get(x.key[0]) || 0) + textSize(x.key[2]) + textSize(x.value)); x.continue(); }; }));
  await tx('meta', 'readonly', async m => { for (const t of await req(m.getAll(IDBKeyRange.bound('thumb:', 'thumb:\uffff')))) thumbs += t.b.size; });
  const kept = await keptSaves(), est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : {};
  const files = allNodes.filter(n => n.kind === 'file'), parts = KINDS.map(k => [k[0], k[1], 0]);
  for (const n of files) parts[KINDS.findIndex(k => k[2](n))][2] += n.size;
  parts.push(['Game saves and cookies', 'g6', [...saves.values()].reduce((a, b) => a + b, 0)], ['Saved thumbnails', 'g7', thumbs]);
  const total = parts.reduce((a, p) => a + p[2], 0);
  $('#stTotal').textContent = size(total);
  $('#stFree').textContent = est.quota ? `iOS lets this app use up to about ${size(est.quota)}, if your iPhone has that much free.` : '';
  const shown = parts.filter(p => p[2] > 0).sort((a, b) => b[2] - a[2]);
  $('#stBar').replaceChildren(...shown.map(p => { const i = document.createElement('i'); i.className = p[1]; i.style.flexGrow = p[2]; return i; }));
  $('#stKinds').replaceChildren(...shown.map(p => { const li = document.createElement('li'), i = document.createElement('i'), b = document.createElement('b'); i.className = p[1]; b.textContent = size(p[2]); li.append(i, p[0], b); return li; }));
  $('#stClear').hidden = !thumbs;
  const row = (n, note, bytes, max, tap) => {
    const li = document.createElement('li'), b = document.createElement('button'); b.className = 'srow';
    b.innerHTML = '<span><b></b><small></small></span><em></em><u><i></i></u>';
    b.querySelector('b').textContent = n; b.querySelector('small').textContent = note; b.querySelector('em').textContent = size(bytes);
    b.querySelector('u i').style.width = max ? Math.max(1, bytes / max * 100) + '%' : 0;
    b.onclick = () => Promise.resolve(tap()).catch(fail); li.append(b); return li;
  };
  const top = allNodes.filter(n => n.parent === 'root').sort(SORTS.big[2]), max = top[0] ? info(top[0]).size : 0;
  $('#stTop').replaceChildren(...top.map(n => row(n.name, n.kind === 'folder' ? count(info(n).files) : (ext(n.name) || 'file').toUpperCase() + ' file', info(n).size, max, async () => {
    if (n.kind !== 'folder') return nodeMenu(n);
    const c = await sheet(n.name, `${size(info(n).size)} · ${count(info(n).files)}`, [{ label: 'Open, largest first', value: 'open' }, { label: 'Delete', danger: true, value: 'del' }]);
    if (c === 'open') { setLook({ sort: 'big' }); show('library'); await openFolder(n.id); }
    if (c === 'del' && await askDelete(n)) { await openFolder(cwd === 'root' || await getNode(cwd) ? cwd : 'root'); await openStorage(); }
  })));
  const by = new Map(allNodes.map(n => [n.id, n])), where = n => { const p = []; for (let x = by.get(n.parent); x; x = by.get(x.parent)) p.unshift(x.name); return p.join(' / ') || 'Files'; };
  const large = [...files].sort((a, b) => b.size - a.size).slice(0, 25);
  $('#stFiles').replaceChildren(...large.map(n => row(n.name, where(n), n.size, large[0].size, () => nodeMenu(n))));
  const sv = [...saves].filter(([id]) => by.has(id)).map(([id, b]) => [by.get(id), b]).concat(kept.map(k => [{ ...k, kept: true }, saves.get(k.id) || 0])).sort((a, b) => b[1] - a[1]);
  $('#stSaves').replaceChildren(...sv.map(([n, b]) => row(n.name, n.kept ? 'Kept from a deleted game' + (n.folder ? ': ' + n.folder : '') : where(n), b, sv[0][1], async () => { await savesMenu(n); await flush(); if (state.view === 'storage') await openStorage(); })));
  $('#stSavesBox').hidden = !sv.length; $('#stTopBox').hidden = !files.length;
}
$('#toStorage').onclick = () => openStorage().catch(fail);
$('#storageBack').onclick = () => { show('library'); openFolder(cwd).catch(fail); };
$('#stClear').onclick = async () => { try { await tx('meta', 'readwrite', m => { m.delete(IDBKeyRange.bound('thumb:', 'thumb:\uffff')); }); toast('Thumbnails cleared. They come back as you browse.'); await openStorage(); } catch (e) { fail(e); } };

/* ---------- tap the top to scroll up ---------- */
let lastTouch = 0, lastFocus = 0;
function toTop() {
  const go = (el, quick) => el.scrollTo({ top: 0, behavior: quick || matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  if (state.view === 'library') go($('#scroll'));
  else if (state.view === 'storage') go($('.stScroll'));
  else if (state.view === 'code' && ed) go(ed.view.scrollDOM, true);
  else if (state.view === 'viewer') try {
    const w = frames.get(state.active).contentWindow, d = w.document;
    go(d.scrollingElement || d.documentElement);
    for (const x of [.25, .5, .75]) for (let e = d.elementFromPoint(w.innerWidth * x, w.innerHeight / 2); e; e = e.parentElement) if (e.scrollTop > 0) go(e); // games that scroll a panel instead of the page
  } catch (e) {}
}
document.addEventListener('click', e => {
  if (sheetDone || e.target.closest('button,input,a,label')) return;
  const v = e.target.closest('.view'), bar = v && v.querySelector('.bar');
  if (v && e.clientY <= Math.max(14, bar.getBoundingClientRect().bottom)) toTop();
});
/* iOS never tells a web app about taps on the clock. It does scroll the page itself up, so the page
   rests one pixel down: if it jumps to 0 with no finger on the screen, the clock was tapped. */
if (navigator.standalone) {
  document.documentElement.classList.add('tapTop');
  const rest = () => { if (scrollY !== 1) scrollTo(0, 1); };
  for (const t of ['focusin', 'focusout']) document.addEventListener(t, () => { lastFocus = Date.now(); });
  if (window.visualViewport) visualViewport.addEventListener('resize', () => { lastFocus = Date.now(); });
  addEventListener('scroll', () => {
    if (scrollY > 0) return;
    const now = Date.now();
    if (!sheetDone && now - lastTouch > 600 && now - lastFocus > 1000) toTop();
    setTimeout(rest, 350);
  }, { passive: true });
  rest(); addEventListener('pageshow', rest); addEventListener('resize', () => setTimeout(rest, 400));
}

/* ---------- gestures: swipe back from the left edge, and pinch ---------- */
function goBack() {
  if (sheetDone) return sheetDone(null);
  if (state.view === 'viewer') $('#toFiles').click();
  else if (state.view === 'code') $('#codeBack').click();
  else if (state.view === 'media') $('#mediaBack').click();
  else if (state.view === 'storage') $('#storageBack').click();
  else if (!$('#up').hidden) $('#up').click();
}
const canGoBack = () => !!sheetDone || state.view !== 'library' || !$('#up').hidden;
let zoomT;
function zoomHint(z) { const h = $('#zoomHint'); h.hidden = false; h.textContent = Math.round(z * 100) + '%'; clearTimeout(zoomT); zoomT = setTimeout(() => { h.hidden = true; }, 700); }
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const span = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

/* win is this window, or the window of a page in the viewer (then id is its file). */
function gestures(win, id) {
  const hint = $('#backHint');
  const scale = () => id && frames.get(id) ? +frames.get(id).dataset.scale || 1 : 1; // how much the frame itself is enlarged
  let edge = null, pinch = null;
  const endEdge = () => { edge = null; hint.style.transform = ''; hint.classList.remove('go'); };
  const on = (n, f, passive = true) => win.addEventListener(n, f, { capture: true, passive });
  for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) on(t, () => { lastTouch = Date.now(); });
  on('gesturestart', e => e.preventDefault(), false);
  on('touchstart', e => {
    const t = e.touches;
    if (t.length === 2) {
      endEdge(); const k = scale();
      const target = id ? 'page' : state.view === 'code' ? 'code' : state.view === 'media' && $('#slide img') ? 'pic' : null;
      if (!target) return;
      const x = (t[0].clientX + t[1].clientX) / 2, y = (t[0].clientY + t[1].clientY) / 2;
      pinch = { target, d: span(t), r: 1, x, y, z: target === 'page' ? +frames.get(id).dataset.zoom || 1 : target === 'code' ? codeSize : pic.z, px: pic.x, py: pic.y };
      if (target === 'page') { pinch.el = win.document.elementFromPoint(x, y); if (pinch.el) { const b = pinch.el.getBoundingClientRect(); pinch.fx = (x - b.left) / (b.width || 1); pinch.fy = (y - b.top) / (b.height || 1); } }
    } else if (t.length === 1 && t[0].clientX * scale() < EDGE && canGoBack()) edge = { x: t[0].clientX, y: t[0].clientY, dx: 0, go: false };
    else edge = null;
  });
  on('touchmove', e => {
    const t = e.touches;
    if (pinch && t.length === 2) {
      pinch.r = span(t) / pinch.d;
      if (pinch.target === 'page') zoomHint(pageZoom(pinch));
      else if (pinch.target === 'code') setCodeSize(pinch.z * pinch.r);
      else { const z = clamp(pinch.z * pinch.r, 1, 5), b = $('#mediaBox').getBoundingClientRect(), cx = pinch.x - b.left - b.width / 2, cy = pinch.y - b.top - b.height / 2, q = z / pinch.z; setPic(z, cx - (cx - pinch.px) * q, cy - (cy - pinch.py) * q); }
      return;
    }
    if (!edge || t.length !== 1) return;
    const k = scale(), dx = (t[0].clientX - edge.x) * k, dy = (t[0].clientY - edge.y) * k;
    if (!edge.go) { if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; if (Math.abs(dy) > dx) { edge = null; return; } edge.go = true; }
    edge.dx = dx;
    hint.style.transform = `translateX(${clamp(dx, 0, 80) * .8}px)`; hint.classList.toggle('go', dx > 70);
  });
  on('touchend', e => {
    if (pinch && e.touches.length < 2) {
      const p = pinch; pinch = null;
      if (p.target === 'page') { const z = pageZoom(p); if (z !== p.z) { setZoom(id, z); keepSpot(win, p, p.z, z); } }
    }
    if (edge) { const go = edge.go && edge.dx > 70; endEdge(); if (go) goBack(); }
  });
  on('touchcancel', () => { pinch = null; endEdge(); });
}
/* Pinching a page changes the size it is laid out at. Text re-wraps to fit, and memory use stays about the same. */
const pageZoom = p => { const z = clamp(p.z * p.r, .4, 3); return Math.abs(z - 1) < .06 ? 1 : Math.round(z * 20) / 20; };
const zoomSave = new Map();
function setZoom(id, z) {
  const f = frames.get(id); if (!f) return;
  for (const k of [...frames.keys()]) if (k !== id) dropFrame(k); // free memory first
  zoom(f, z); stores.get(id).zoom = z;
  clearTimeout(zoomSave.get(id)); // remembered only once it has proved stable
  zoomSave.set(id, setTimeout(async () => { try { const n = await getNode(id); if (n) await putNode({ ...n, zoom: z }); } catch (e) {} }, 2500));
}
function keepSpot(win, p, from, to) {
  requestAnimationFrame(() => { try {
    if (!p.el || !p.el.isConnected) return;
    if (from < 1 || to < 1) { if (p.el.getBoundingClientRect().height < win.innerHeight * 3 && p.el !== win.document.body) p.el.scrollIntoView({ block: 'center' }); return; }
    const b = p.el.getBoundingClientRect(), k = from / to;
    let dx = b.left + b.width * p.fx - p.x * k, dy = b.top + b.height * p.fy - p.y * k;
    for (let e = p.el; e && (Math.abs(dx) > 1 || Math.abs(dy) > 1); e = e.parentElement) { const x = e.scrollLeft, y = e.scrollTop; e.scrollLeft += dx; e.scrollTop += dy; dx -= e.scrollLeft - x; dy -= e.scrollTop - y; }
  } catch (e) {} });
}
gestures(window);

let codeSize = 14; try { codeSize = +localStorage.getItem('hv-code') || 14; } catch (e) {}
function setCodeSize(v) { codeSize = clamp(v, 9, 30); document.documentElement.style.setProperty('--code', codeSize.toFixed(1) + 'px'); if (ed) ed.view.requestMeasure(); try { localStorage.setItem('hv-code', codeSize); } catch (e) {} }
setCodeSize(codeSize);

/* Zooming a picture: pinch or double-tap, then drag to look around. */
function setPic(z, x, y) {
  const img = $('#slide img'); if (!img) return;
  const b = $('#mediaBox').getBoundingClientRect(), mx = Math.max(0, (img.offsetWidth * z - b.width) / 2), my = Math.max(0, (img.offsetHeight * z - b.height) / 2);
  pic.z = z; pic.x = clamp(x, -mx, mx); pic.y = clamp(y, -my, my);
  img.style.transform = z === 1 ? '' : `translate(${pic.x}px,${pic.y}px) scale(${z})`;
}
/* True where a tap belongs to the player's own buttons: the bar along the bottom, the top corners and the middle. */
function onControls(el, x, y) {
  const m = el.closest && el.closest('video,audio'); if (!m) return false;
  if (m.tagName === 'AUDIO') return true;
  const b = m.getBoundingClientRect();
  return y > b.bottom - 72 || (y < b.top + 56 && (x < b.left + 110 || x > b.right - 110)) || Math.hypot(x - b.left - b.width / 2, y - b.top - b.height / 2) < 48;
}
{ let bareT = 0, d = null, last = 0, lx = 0, ly = 0, tap = null; const box = $('#mediaBox');
  box.addEventListener('touchstart', e => { const t = e.touches[0]; tap = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, at: Date.now(), n: mediaAt } : null; d = pic.z > 1 && e.touches.length === 1 ? { x: t.clientX - pic.x, y: t.clientY - pic.y } : null; }, { passive: true });
  box.addEventListener('touchmove', e => { const m = e.touches[0]; if (tap && Math.hypot(m.clientX - tap.x, m.clientY - tap.y) > 10) tap = null; if (!tap) clearTimeout(bareT); if (d && e.touches.length === 1) { e.preventDefault(); setPic(pic.z, e.touches[0].clientX - d.x, e.touches[0].clientY - d.y); } }, { passive: false });
  box.addEventListener('touchend', e => {
    if (e.touches.length) return; const t = e.changedTouches[0], now = Date.now();
    // only two still, quick taps on the same picture count; swipes and pinches never do
    if (!tap || now - tap.at > 250 || tap.n !== mediaAt || Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > 10) { last = 0; tap = null; return; }
    clearTimeout(bareT);
    if (now - last < 320 && Math.hypot(t.clientX - lx, t.clientY - ly) < 30 && $('#slide img')) {
      const b = box.getBoundingClientRect(), cx = t.clientX - b.left - b.width / 2, cy = t.clientY - b.top - b.height / 2;
      pic.z > 1 ? setPic(1, 0, 0) : setPic(2.5, -cx * 1.5, -cy * 1.5); last = 0;
    } else {
      last = now; lx = t.clientX; ly = t.clientY;
      // a single tap hides or shows the bars, after a moment in case it is a double-tap
      if (!onControls(e.target, lx, ly)) bareT = setTimeout(() => { if (state.view === 'media' && !sheetDone) setBare(!document.body.classList.contains('bare')); }, 330);
    }
  });
}

/* ---------- code ---------- */
let edNode = null, edFrom = 'library', dirty = false, editorJS = null, edLocked = false;
const loadEditor = () => editorJS ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'editor.js'; s.onload = ok; s.onerror = () => { editorJS = null; no(Error('The editor could not load')); }; document.head.append(s); });
async function openCode(n, edit = false) {
  if (n.size > 60 * 1048576 && !confirm(`This file is ${size(n.size)}. Opening its code may run the app out of memory. Open anyway?`)) return;
  toast('Opening code…', 0);
  const [blob] = await Promise.all([getBlob(n.id), loadEditor()]);
  const buf = await blob.arrayBuffer();
  let text; edLocked = false;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (_) { text = new TextDecoder('windows-1252').decode(buf); edLocked = true; }
  edFrom = state.view === 'viewer' ? 'viewer' : 'library'; edNode = n;
  show('code');
  $('#codeName').textContent = n.name;
  if (ed) ed.destroy();
  ed = HVEditor.create($('#codeBox'), { text, lang: ext(n.name), highlight: blob.size < 3 * 1048576, onChange: () => setDirty(true) });
  setDirty(false); setEditing(edit && !edLocked);
  $('#codeView').hidden = !isHtml(n.name);
  if (edLocked) toast('Read only: this file is not plain UTF-8 text.', 5000); else $('#toast').classList.remove('on');
}
function setDirty(d) { dirty = d; $('#codeSave').disabled = !d; }
function setEditing(on) { ed.setEditable(on); $('#codeEdit').textContent = on ? 'Done' : 'Edit'; $('#codeEdit').setAttribute('aria-pressed', on); $('#codeEdit').disabled = edLocked; }
$('#codeEdit').onclick = () => setEditing($('#codeEdit').getAttribute('aria-pressed') !== 'true');
$('#codeFind').onclick = () => ed.find();
async function saveCode() {
  await writeFile(edNode.parent, edNode.name, new Blob([ed.getText()]));
  dropFrame(edNode.id); setDirty(false); toast('Saved');
}
$('#codeSave').onclick = () => saveCode().catch(fail);
const closeEditor = () => { if (ed) ed.destroy(); ed = null; setDirty(false); };
$('#codeBack').onclick = async () => {
  if (dirty && !confirm('Leave without saving your changes?')) return;
  closeEditor(); if (edFrom === 'viewer') activate(edNode.id).catch(fail); else { show('library'); openFolder(cwd).catch(fail); }
};
$('#codeView').onclick = async () => { try { if (dirty) await saveCode(); const n = edNode; closeEditor(); await openTab(n); } catch (e) { fail(e); } };

/* ---------- start ---------- */
(async () => {
  setTheme(document.documentElement.dataset.theme || 'light'); setLook({});
  if (!('serviceWorker' in navigator)) return toast('Open this page in Safari over https, not in a private tab.', 0);
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => toast('An update is ready. Close the app and open it again.', 8000));
  navigator.serviceWorker.register('sw.js').catch(fail);
  const s = await tx('meta', 'readonly', m => req(m.get('state')));
  if (s) { state.tabs = (await Promise.all(s.tabs.map(getNode))).filter(Boolean); state.active = s.active; }
  await Promise.race([loadIndex(), new Promise(ok => setTimeout(ok, 250))]); // normally ready at once
  drawTabs();
  if (s && s.view === 'viewer' && state.tabs.some(t => t.id === s.active)) {
    // If the last two starts ended in a crash, open the file list instead of crashing again.
    let n = 0; try { n = +localStorage.getItem('hv-starts') || 0; localStorage.setItem('hv-starts', n + 1); } catch (e) {}
    const calm = () => { try { localStorage.setItem('hv-starts', 0); } catch (e) {} };
    setTimeout(calm, 12000); document.addEventListener('visibilitychange', () => { if (document.hidden) calm(); });
    if (n >= 2) { calm(); toast('The last page kept crashing, so it was not reopened.', 7000); saveState(); }
    else await activate(s.active);
  }
  await openFolder('root');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), app = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  $('#install').hidden = !(ios && !app);
  $('#space').textContent = 'Version ' + VERSION;
})().catch(fail);

/* lz-string 1.5.0, MIT License, (c) 2013 pieroxy. SugarCube packs its saves with it. */
var LZString=function(){var r=String.fromCharCode,o="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",n="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$",e={};function t(r,o){if(!e[r]){e[r]={};for(var n=0;n<r.length;n++)e[r][r.charAt(n)]=n}return e[r][o]}var i={compressToBase64:function(r){if(null==r)return"";var n=i._compress(r,6,function(r){return o.charAt(r)});switch(n.length%4){default:case 0:return n;case 1:return n+"===";case 2:return n+"==";case 3:return n+"="}},decompressFromBase64:function(r){return null==r?"":""==r?null:i._decompress(r.length,32,function(n){return t(o,r.charAt(n))})},compressToUTF16:function(o){return null==o?"":i._compress(o,15,function(o){return r(o+32)})+" "},decompressFromUTF16:function(r){return null==r?"":""==r?null:i._decompress(r.length,16384,function(o){return r.charCodeAt(o)-32})},compressToUint8Array:function(r){for(var o=i.compress(r),n=new Uint8Array(2*o.length),e=0,t=o.length;e<t;e++){var s=o.charCodeAt(e);n[2*e]=s>>>8,n[2*e+1]=s%256}return n},decompressFromUint8Array:function(o){if(null==o)return i.decompress(o);for(var n=new Array(o.length/2),e=0,t=n.length;e<t;e++)n[e]=256*o[2*e]+o[2*e+1];var s=[];return n.forEach(function(o){s.push(r(o))}),i.decompress(s.join(""))},compressToEncodedURIComponent:function(r){return null==r?"":i._compress(r,6,function(r){return n.charAt(r)})},decompressFromEncodedURIComponent:function(r){return null==r?"":""==r?null:(r=r.replace(/ /g,"+"),i._decompress(r.length,32,function(o){return t(n,r.charAt(o))}))},compress:function(o){return i._compress(o,16,function(o){return r(o)})},_compress:function(r,o,n){if(null==r)return"";var e,t,i,s={},u={},a="",p="",c="",l=2,f=3,h=2,d=[],m=0,v=0;for(i=0;i<r.length;i+=1)if(a=r.charAt(i),Object.prototype.hasOwnProperty.call(s,a)||(s[a]=f++,u[a]=!0),p=c+a,Object.prototype.hasOwnProperty.call(s,p))c=p;else{if(Object.prototype.hasOwnProperty.call(u,c)){if(c.charCodeAt(0)<256){for(e=0;e<h;e++)m<<=1,v==o-1?(v=0,d.push(n(m)),m=0):v++;for(t=c.charCodeAt(0),e=0;e<8;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}else{for(t=1,e=0;e<h;e++)m=m<<1|t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t=0;for(t=c.charCodeAt(0),e=0;e<16;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}0==--l&&(l=Math.pow(2,h),h++),delete u[c]}else for(t=s[c],e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;0==--l&&(l=Math.pow(2,h),h++),s[p]=f++,c=String(a)}if(""!==c){if(Object.prototype.hasOwnProperty.call(u,c)){if(c.charCodeAt(0)<256){for(e=0;e<h;e++)m<<=1,v==o-1?(v=0,d.push(n(m)),m=0):v++;for(t=c.charCodeAt(0),e=0;e<8;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}else{for(t=1,e=0;e<h;e++)m=m<<1|t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t=0;for(t=c.charCodeAt(0),e=0;e<16;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}0==--l&&(l=Math.pow(2,h),h++),delete u[c]}else for(t=s[c],e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;0==--l&&(l=Math.pow(2,h),h++)}for(t=2,e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;for(;;){if(m<<=1,v==o-1){d.push(n(m));break}v++}return d.join("")},decompress:function(r){return null==r?"":""==r?null:i._decompress(r.length,32768,function(o){return r.charCodeAt(o)})},_decompress:function(o,n,e){var t,i,s,u,a,p,c,l=[],f=4,h=4,d=3,m="",v=[],g={val:e(0),position:n,index:1};for(t=0;t<3;t+=1)l[t]=t;for(s=0,a=Math.pow(2,2),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;switch(s){case 0:for(s=0,a=Math.pow(2,8),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;c=r(s);break;case 1:for(s=0,a=Math.pow(2,16),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;c=r(s);break;case 2:return""}for(l[3]=c,i=c,v.push(c);;){if(g.index>o)return"";for(s=0,a=Math.pow(2,d),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;switch(c=s){case 0:for(s=0,a=Math.pow(2,8),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;l[h++]=r(s),c=h-1,f--;break;case 1:for(s=0,a=Math.pow(2,16),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;l[h++]=r(s),c=h-1,f--;break;case 2:return v.join("")}if(0==f&&(f=Math.pow(2,d),d++),l[c])m=l[c];else{if(c!==h)return null;m=i+i.charAt(0)}v.push(m),l[h++]=i+m.charAt(0),i=m,0==--f&&(f=Math.pow(2,d),d++)}}};return i}();"function"==typeof define&&define.amd?define(function(){return LZString}):"undefined"!=typeof module&&null!=module?module.exports=LZString:"undefined"!=typeof angular&&null!=angular&&angular.module("LZString",[]).factory("LZString",function(){return LZString});
