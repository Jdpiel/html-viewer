/* HTML Viewer service worker.
   1. Keeps the app itself on the phone so it opens offline.
   2. Serves imported files at run/<fileId>/<path>, so a page can find its own images, videos and scripts. */
const CACHE = 'html-viewer-v14';
const BASE = new URL('./', self.location).pathname;
const RUN = BASE + 'run/';
const SHELL = ['./', 'app.js', 'editor.js', 'manifest.webmanifest', 'icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('html-viewer-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || !u.pathname.startsWith(BASE)) return;
  if (u.pathname.startsWith(RUN)) { e.respondWith(run(e.request, u)); return; }
  if (e.request.method === 'GET') e.respondWith(shell(e, u));
});

async function shell(e, u) {
  const c = await caches.open(CACHE);
  const key = e.request.mode === 'navigate' ? BASE : u.pathname;
  const hit = await c.match(key, { ignoreSearch: true });
  const net = fetch(new Request(u.origin + key, { cache: 'no-cache' }))
    .then(r => (r.ok ? c.put(key, r.clone()).then(() => r) : r));
  if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
  return net;
}

/* ---------- database (same layout as app.js) ---------- */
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
    r.onsuccess = () => {
      const d = r.result;
      d.onclose = () => { dbp = null; };
      d.onversionchange = () => { d.close(); dbp = null; };
      ok(d);
    };
    r.onerror = () => { dbp = null; no(r.error); };
  });
}
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

const lower = new Map();
async function find(parts, retry = true) {
  try {
    const t = (await openDB()).transaction(['nodes', 'blobs']);
    const nodes = t.objectStore('nodes');
    let parent = 'root', node = null;
    for (const p of parts) {
      node = await req(nodes.index('path').get([parent, p]));
      if (!node) { // games made on Windows often get upper/lower case wrong
        // the folder's names are remembered for a few seconds, as a game may ask for many files at once
        let c = lower.get(parent);
        if (!c || Date.now() - c.at > 5000) {
          c = { at: Date.now(), map: new Map((await req(nodes.index('parent').getAll(parent))).map(n => [n.name.toLowerCase(), n])) };
          if (lower.size > 20) lower.clear(); lower.set(parent, c);
        }
        node = c.map.get(p.toLowerCase());
      }
      if (!node) return null;
      parent = node.id;
    }
    if (!node || node.kind !== 'file') return null;
    return { node, blob: await req(t.objectStore('blobs').get(node.id)) };
  } catch (err) {
    dbp = null; // iOS can drop the connection while the app is in the background
    if (retry) return find(parts, false);
    throw err;
  }
}

async function run(request, u) {
  if (request.mode === 'navigate' && request.destination === 'document') return Response.redirect(BASE, 302);
  const raw = u.pathname.slice(RUN.length).split('/');
  const id = raw.shift();
  if (raw[0] === '__shim.js') {
    return new Response('(' + shim + ')()', { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  let hit;
  try { hit = await find(raw.filter(Boolean).map(decodeURIComponent)); }
  catch (err) { return new Response('Storage error: ' + err.message, { status: 500 }); }
  if (!hit || !hit.blob) return new Response('File not found', { status: 404 });

  const { node, blob } = hit;
  const h = { 'Content-Type': node.type || 'application/octet-stream', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  const page = request.destination === 'iframe' || request.destination === 'frame' || request.mode === 'navigate';

  if (page && /\.(x?html?)$/i.test(node.name)) {
    // Only the first 64 KB is examined, so a 200 MB game starts as quickly as a small page.
    const top = new TextDecoder('latin1').decode(await blob.slice(0, 65536).arrayBuffer());
    const m = /<head(\s[^>]*)?>/i.exec(top) || /<html(\s[^>]*)?>/i.exec(top) || /<!doctype[^>]*>/i.exec(top);
    const at = m ? m.index + m[0].length : (top.startsWith('\xEF\xBB\xBF') ? 3 : 0);
    const cs = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(top);
    h['Content-Type'] = 'text/html; charset=' + (cs ? cs[1] : 'utf-8');
    return new Response(new Blob([blob.slice(0, at), `<script src="${RUN}${id}/__shim.js"></script>`, blob.slice(at)]), { headers: h });
  }

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (range && (range[1] || range[2])) { // iPhone video needs partial responses
    const size = blob.size;
    const start = range[1] ? +range[1] : Math.max(0, size - +range[2]);
    const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    h['Content-Range'] = `bytes ${start}-${end}/${size}`;
    h['Content-Length'] = String(end - start + 1);
    return new Response(blob.slice(start, end + 1), { status: 206, headers: h });
  }
  h['Content-Length'] = String(blob.size);
  return new Response(blob, { headers: h });
}

/* ---------- runs inside every opened page, before the page's own scripts ---------- */
function shim() {
  let host = null;
  try { host = window.top !== window && window.top.HV; } catch (e) {}
  if (!host) return;
  const id = location.pathname.split('/run/')[1].split('/')[0];
  const S = host.attach(id);
  if (!S) return;

  // Storage with no 5 MB limit. Reads come from memory, writes go to IndexedDB.
  function storage(area) {
    const m = S[area];
    const api = {
      getItem: k => (m.has(k = String(k)) ? m.get(k) : null),
      setItem: (k, v) => { k = String(k); v = String(v); if (m.get(k) !== v) { m.set(k, v); host.put(id, area, k, v); } },
      removeItem: k => { k = String(k); if (m.delete(k)) host.put(id, area, k, null); },
      clear: () => { for (const k of [...m.keys()]) api.removeItem(k); },
      key: i => [...m.keys()][i] ?? null
    };
    return new Proxy(Object.create(Storage.prototype), {
      // hasOwnProperty, toString and friends must exist here just as on real storage: SugarCube 2 calls them.
      get: (t, k) => k === 'length' ? m.size : Object.hasOwn(api, k) ? api[k] : k in t ? Reflect.get(t, k) : m.get(k),
      set: (t, k, v) => { api.setItem(k, v); return true; },
      has: (t, k) => k in t || m.has(k),
      deleteProperty: (t, k) => { api.removeItem(k); return true; },
      defineProperty: (t, k, d) => { api.setItem(k, d.value); return true; },
      ownKeys: () => [...m.keys()],
      getOwnPropertyDescriptor: (t, k) => typeof k === 'string' && m.has(k) ? { value: m.get(k), writable: true, enumerable: true, configurable: true } : undefined
    });
  }
  const ls = storage('ls'), ss = storage('ss');
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => ls });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => ss });

  // Cookies, kept separately for each file.
  const jar = S.ck;
  const drop = k => { if (jar.delete(k)) host.put(id, 'ck', k, null); };
  Object.defineProperty(Document.prototype, 'cookie', {
    configurable: true,
    get() {
      const out = [];
      for (const [k, s] of [...jar]) {
        const c = JSON.parse(s);
        if (c.x && c.x <= Date.now()) drop(k); else out.push(k ? k + '=' + c.v : c.v);
      }
      return out.join('; ');
    },
    set(str) {
      const [pair, ...attrs] = String(str).split(';');
      const eq = pair.indexOf('=');
      const k = eq < 0 ? '' : pair.slice(0, eq).trim(), v = pair.slice(eq + 1).trim();
      let x = 0, age = null;
      for (const a of attrs) {
        const i = a.indexOf('='), n = a.slice(0, i < 0 ? undefined : i).trim().toLowerCase(), w = a.slice(i + 1).trim();
        if (n === 'expires') x = Date.parse(w) || 0;
        if (n === 'max-age' && w !== '' && !isNaN(w)) age = +w;
      }
      if (age !== null) x = age <= 0 ? 1 : Date.now() + age * 1000;
      if (x && x <= Date.now()) { drop(k); return; }
      const s = JSON.stringify({ v, x });
      if (jar.get(k) !== s) { jar.set(k, s); host.put(id, 'ck', k, s); }
    }
  });

  // Games that use IndexedDB themselves each get their own databases.
  const P = IDBFactory.prototype, pre = 'g:' + id + ':', io = P.open, idel = P.deleteDatabase, dbs = P.databases;
  P.open = function (n, v) { return v === undefined ? io.call(this, pre + n) : io.call(this, pre + n, v); };
  P.deleteDatabase = function (n) { return idel.call(this, pre + n); };
  if (dbs) P.databases = function () { return dbs.call(this).then(l => l.filter(d => d.name.startsWith(pre)).map(d => ({ name: d.name.slice(pre.length), version: d.version }))); };
  if (window.ServiceWorkerContainer) ServiceWorkerContainer.prototype.register = () => Promise.reject(new DOMException('Not available in the viewer', 'SecurityError'));

  // Downloads. iOS blocks most of these inside apps, so hand them to the viewer.
  const blobs = new Map(), mk = URL.createObjectURL, rv = URL.revokeObjectURL;
  URL.createObjectURL = function (o) { const u = mk.call(URL, o); if (o instanceof Blob) blobs.set(u, o); return u; };
  URL.revokeObjectURL = function (u) { rv.call(URL, u); setTimeout(() => blobs.delete(u), 60000); };
  const save = (href, name) => {
    const b = blobs.get(href);
    if (!name) name = /^(blob|data):/.test(href) ? 'download' : decodeURIComponent(href.split(/[?#]/)[0].split('/').pop()) || 'download';
    if (b) { host.download(id, name, b); return; }
    fetch(href).then(r => { if (!r.ok) throw Error(r.status); return r.blob(); })
      .then(x => host.download(id, name, x), () => host.toast('That download could not be read.'));
  };
  const disp = EventTarget.prototype.dispatchEvent, clk = HTMLElement.prototype.click;
  const loose = el => el instanceof HTMLAnchorElement && el.hasAttribute('download') && el.href && !el.isConnected;
  EventTarget.prototype.dispatchEvent = function (ev) {
    if (ev && ev.type === 'click' && loose(this)) { save(this.href, this.download); return true; }
    return disp.call(this, ev);
  };
  HTMLElement.prototype.click = function () {
    if (loose(this)) { save(this.href, this.download); return; }
    if (this instanceof HTMLInputElement) freePicker(this);
    return clk.call(this);
  };
  // iOS greys out unknown types such as .save, so let file pickers show everything.
  const freePicker = i => { if (i.type === 'file' && i.accept && !/^\s*(image|video|audio)\//.test(i.accept)) i.removeAttribute('accept'); };
  window.addEventListener('click', ev => {
    const t = ev.composedPath()[0];
    if (!(t instanceof Element)) return;
    const lab = t.closest('label');
    if (t instanceof HTMLInputElement) freePicker(t);
    else if (lab && lab.control instanceof HTMLInputElement) freePicker(lab.control);
    const a = t.closest('a[href]');
    if (!a) return;
    if (a.hasAttribute('download')) { ev.preventDefault(); save(a.href, a.download); }
    else if (a.target && a.target !== '_self' && a.origin === location.origin) a.target = '_self';
    else if (/^https?:/.test(a.href) && a.origin !== location.origin && (!a.target || a.target === '_self')) a.target = '_blank';
  }, true);
  const wo = window.open;
  window.open = function (u, ...r) {
    if (/^(blob|data):/.test(String(u || ''))) { save(String(u)); return null; }
    return wo.call(window, u, ...r);
  };
  // Save libraries check for "Safari" in the browser name, which Home Screen apps leave out.
  if (!/Safari\//.test(navigator.userAgent)) {
    const ua = navigator.userAgent + ' Safari/604.1';
    Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, get: () => ua });
  }

  // Pinching is handled by the viewer: magnifying a whole game makes iPhone run out of memory.
  if (host.gestures) {
    host.gestures(window, id);
    const s = document.createElement('style');
    s.textContent = 'html{touch-action:pan-x pan-y;overscroll-behavior:contain}';
    document.documentElement.append(s);
  }

  // Sizes below 100% are applied inside the page. Shrinking the frame from outside makes
  // WebKit think most of the page is off screen, and it then pauses GIFs and animated WebPs.
  window.__hvZoom = z => { document.documentElement.style.zoom = z < 1 ? z : ''; };
  if (S.zoom < 1) window.__hvZoom(S.zoom);

  // Mute and volume for everything the page plays.
  // iPhone ignores a page's volume setting on audio and video, so a level between 0 and 100%
  // is applied by passing the sound through Web Audio. Muting never needs that.
  const M = HTMLMediaElement.prototype, info = new WeakMap(), refs = new Set(), gains = new Set();
  const nMuted = Object.getOwnPropertyDescriptor(M, 'muted'), nVol = Object.getOwnPropertyDescriptor(M, 'volume');
  const level = () => (S.mute ? 0 : S.volume ?? 1);
  const probe = document.createElement('audio'); nVol.set.call(probe, .5);
  const volOK = nVol.get.call(probe) === .5;
  let ctx = null;
  const wake = () => { if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); };
  function media(el) {
    let i = info.get(el);
    if (!i) { i = { muted: nMuted.get.call(el), vol: volOK ? nVol.get.call(el) : 1, gain: null, loop: null }; info.set(el, i); refs.add(new WeakRef(el)); fixLoop(el, i); }
    level() !== 1 && apply(el, i);
    return i;
  }
  // Safari's own looping freezes WebM after the second play. For those the viewer does the looping,
  // while the page still sees its "loop" setting unchanged and gets no "ended" event.
  const nLoop = Object.getOwnPropertyDescriptor(M, 'loop');
  const webm = el => { const s = el.currentSrc || el.src || ''; return /\.webm([?#]|$)/i.test(s) || /^data:video\/webm/i.test(s) || /^video\/webm/i.test((blobs.get(s) || {}).type || ''); };
  function fixLoop(el, i) {
    const take = () => { if (i.loop === null && nLoop.get.call(el) && webm(el)) { i.loop = true; nLoop.set.call(el, false); } };
    for (const t of ['loadedmetadata', 'playing', 'timeupdate']) el.addEventListener(t, take);
    el.addEventListener('emptied', () => { if (i.loop !== null) { nLoop.set.call(el, i.loop); i.loop = null; } }); // a new source starts afresh
    el.addEventListener('ended', e => { if (i.loop) { e.stopImmediatePropagation(); host.restart(el); } }, true);
    host.guardLoop(el, () => el.loop);
  }
  Object.defineProperty(M, 'loop', { configurable: true, enumerable: true,
    get() { const i = info.get(this); return i && i.loop !== null ? i.loop : nLoop.get.call(this); },
    set(v) { const i = info.get(this); if (i && i.loop !== null) i.loop = !!v; else nLoop.set.call(this, v); } });
  const near = el => { const s = el.currentSrc || el.src; return !!s && (/^(blob|data):/.test(s) || s.startsWith(location.origin + '/')); };
  function apply(el, i) {
    const l = level(), m = i.muted || l === 0;
    if (nMuted.get.call(el) !== m) nMuted.set.call(el, m);
    if (volOK) { nVol.set.call(el, i.vol * l); return; }
    if (!i.gain && l > 0 && l < 1 && near(el)) {
      if (!ctx) { ctx = new AudioContext(); ctx.onstatechange = () => { if (ctx.state === 'running') applyAll(); }; }
      if (ctx.state !== 'running') { wake(); return; } // rerouting now would silence it; runs again once awake
      const g = ctx.createGain();
      try { nConnect.call(ctx.createMediaElementSource(el), g); nConnect.call(g, ctx.destination); i.gain = g; } catch (e) { i.gain = null; }
    }
    if (i.gain) i.gain.gain.value = i.vol * (l || 1);
  }
  const applyAll = () => {
    for (const r of refs) { const el = r.deref(); if (el) apply(el, info.get(el)); else refs.delete(r); }
    for (const g of gains) g.gain.value = level();
  };
  Object.defineProperty(M, 'muted', { configurable: true, enumerable: true,
    get() { const i = info.get(this); return i ? i.muted : nMuted.get.call(this); },
    set(v) { const i = media(this); i.muted = !!v; nMuted.set.call(this, i.muted || level() === 0); } });
  Object.defineProperty(M, 'volume', { configurable: true, enumerable: true,
    get() { const i = info.get(this); return i ? i.vol : nVol.get.call(this); },
    set(v) { nVol.set.call(this, v); const i = media(this); i.vol = +v; apply(this, i); } });
  const nConnect = window.AudioNode && AudioNode.prototype.connect, nDis = window.AudioNode && AudioNode.prototype.disconnect;
  if (nConnect) {
    const masters = new WeakMap();
    const master = d => {
      let g = masters.get(d);
      if (!g) { g = d.context.createGain(); g.gain.value = level(); nConnect.call(g, d); masters.set(d, g); gains.add(g); }
      return g;
    };
    const live = d => d instanceof AudioDestinationNode && d.context instanceof AudioContext;
    AudioNode.prototype.connect = function (d, ...r) { if (live(d)) { nConnect.call(this, master(d), ...r); return d; } return nConnect.call(this, d, ...r); };
    AudioNode.prototype.disconnect = function (d, ...r) { return d === undefined ? nDis.call(this) : nDis.call(this, live(d) ? master(d) : d, ...r); };
  }
  for (const t of ['touchend', 'click', 'keydown']) window.addEventListener(t, wake, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  window.__hvSound = () => {
    applyAll();
    for (let k = 0; k < window.frames.length; k++) try { window.frames[k].__hvSound(); } catch (e) {}
  };

  // iPhone opens videos full screen unless they are marked to play in the page.
  let inline = S.inline !== false;
  const mark = v => { for (const a of ['playsinline', 'webkit-playsinline']) { if (inline && !v.hasAttribute(a)) { v.setAttribute(a, ''); v.__hv = true; } else if (!inline && v.__hv) v.removeAttribute(a); } };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { if (this instanceof HTMLVideoElement) mark(this); media(this); return play.call(this); };
  new MutationObserver(list => {
    for (const r of list) for (const n of r.addedNodes) {
      if (n instanceof HTMLMediaElement) { if (n instanceof HTMLVideoElement) mark(n); media(n); }
      else if (n.firstElementChild) n.querySelectorAll('video,audio').forEach(v => { if (v instanceof HTMLVideoElement) mark(v); media(v); });
    }
  }).observe(document, { childList: true, subtree: true });
  window.__hvInline = on => { inline = on; document.querySelectorAll('video').forEach(mark); };

  // "Darken page"
  window.__hvDark = on => {
    let s = document.getElementById('__hv_dark');
    if (!on) { if (s) s.remove(); return; }
    if (s) return;
    s = document.createElement('style'); s.id = '__hv_dark';
    s.textContent = 'html{background:#fff!important;filter:invert(.92) hue-rotate(180deg)!important}img,video,canvas,picture,iframe{filter:invert(1) hue-rotate(180deg)!important}';
    (document.head || document.documentElement).append(s);
  };
  if (S.dark) window.__hvDark(true);
}
