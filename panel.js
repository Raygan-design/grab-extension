// Grab – side panel: lists every image/video on the current tab, like an image grabber,
// with format, dimensions and file size, and downloads the ones you pick.

const $ = (s) => document.querySelector(s);
const state = { tabId: null, items: [], onScreen: new Set(), byKey: new Map(), selected: new Set(), type: 'all', min: 0, sort: 'page' };
const meta = new Map(); // key -> { w, h, bytes, mime, probed, sizeFailed }
const cards = new Map(); // key -> element

const M = (it) => {
  let m = meta.get(it.key);
  if (!m) meta.set(it.key, (m = { w: Number(it.width) || 0, h: Number(it.height) || 0 }));
  return m;
};

// ---------- formatting ----------
const MIME_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
  'image/heic': 'heic', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};
function fmt(it) {
  const m = M(it);
  let e = MIME_EXT[m.mime];
  if (!e && it.url.startsWith('data:')) e = it.url.slice(5).split(/[;,]/)[0].split('/')[1];
  if (!e) e = (it.url.match(/\.(jpe?g|png|webp|gif|avif|heic|mp4|webm|mov|m4v)(?:[?#]|$)/i) || [])[1];
  if (!e) e = it.type === 'video' ? 'mp4' : 'img';
  return e.replace('jpeg', 'jpg').toUpperCase();
}
const size = (m) =>
  m.bytes ? (m.bytes < 1048576 ? `${Math.max(1, Math.round(m.bytes / 1024))} KB` : `${(m.bytes / 1048576).toFixed(1)} MB`)
  : m.sizeFailed ? '— KB' : '…';

// ---------- size probing (only for cards scrolled into view) ----------
const queue = [];
let running = 0;
function probe(it) {
  const m = M(it);
  if (m.probed) return;
  m.probed = true;
  queue.push(it);
  pump();
}
function pump() {
  while (running < 6 && queue.length) {
    const it = queue.shift();
    running++;
    probeOne(it).finally(() => {
      running--;
      pump();
    });
  }
}
async function probeOne(it) {
  const m = M(it);
  if (it.segments) { m.sizeFailed = true; return updateCard(it); }
  if (it.url.startsWith('data:')) {
    m.bytes = Math.round((it.url.length - it.url.indexOf(',') - 1) * 0.75);
    m.mime = it.url.slice(5).split(/[;,]/)[0];
    return updateCard(it);
  }
  try {
    let len = 0, type = '';
    try {
      const r = await fetch(it.url, { method: 'HEAD', credentials: 'include' });
      if (r.ok) {
        len = Number(r.headers.get('content-length')) || 0;
        type = r.headers.get('content-type') || '';
      }
    } catch {}
    if (!len) {
      const ac = new AbortController();
      const r = await fetch(it.url, { headers: { Range: 'bytes=0-0' }, credentials: 'include', signal: ac.signal });
      const cr = r.headers.get('content-range');
      len = cr ? Number(cr.split('/')[1]) || 0 : r.status === 200 ? Number(r.headers.get('content-length')) || 0 : 0;
      type = r.headers.get('content-type') || type;
      ac.abort();
    }
    if (len) m.bytes = len;
    else m.sizeFailed = true;
    if (type) m.mime = type.split(';')[0].trim();
  } catch {
    m.sizeFailed = true;
  }
  updateCard(it);
}

const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const it = state.byKey.get(e.target.dataset.key);
      if (it) probe(it);
      io.unobserve(e.target);
    }
  },
  { root: $('#list'), rootMargin: '600px' }
);

// ---------- cards ----------
const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>';

function card(it) {
  let c = cards.get(it.key);
  if (c) return c;
  c = document.createElement('div');
  c.className = 'card';
  c.dataset.key = it.key;
  const hq = it.hq ? `<span class="b hq">${it.site === 'tiktok' && it.type === 'video' ? 'No watermark' : 'Original'}</span>` : '';
  c.innerHTML = `
    <div class="badges"><span class="b now" hidden>On screen</span>${hq}<span class="b fmt"></span><span class="b dim"></span><span class="b size"></span></div>
    <div class="thumb"><div class="check"></div><button class="dl" title="Download this">${DOWN}</button></div>
    <div class="url"></div>`;
  c.querySelector('.url').textContent = it.url.startsWith('data:') ? 'Embedded image (data URL)' : it.url;
  c.querySelector('.url').title = it.url.slice(0, 500);

  const th = c.querySelector('.thumb');
  const m = M(it);
  if (it.type === 'image' || it.poster) {
    const img = new Image();
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.onload = () => {
      if (it.type === 'image' && !Number(it.width)) {
        m.w = img.naturalWidth;
        m.h = img.naturalHeight;
      } else if (it.type === 'image' && !m.h && m.w) {
        m.h = Math.round((img.naturalHeight * m.w) / img.naturalWidth);
      }
      updateCard(it);
    };
    img.onerror = () => th.classList.add('broken');
    img.src = it.type === 'image' ? it.url : it.poster;
    th.prepend(img);
  } else {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    v.playsInline = true;
    v.onloadedmetadata = () => {
      if (!m.w) {
        m.w = v.videoWidth;
        m.h = v.videoHeight;
        updateCard(it);
      }
    };
    v.onerror = () => th.classList.add('broken');
    v.src = it.url;
    th.prepend(v);
  }
  if (it.type === 'video') th.insertAdjacentHTML('beforeend', `<span class="play">${PLAY}Video</span>`);

  c.addEventListener('click', (e) => {
    if (e.target.closest('.dl')) return;
    toggle(it.key);
  });
  c.querySelector('.dl').addEventListener('click', () => download([it]));

  cards.set(it.key, c);
  io.observe(c);
  return c;
}

function updateCard(it) {
  const c = cards.get(it.key);
  if (!c) return;
  const m = M(it);
  c.querySelector('.fmt').textContent = fmt(it);
  c.querySelector('.dim').textContent = m.w && m.h ? `${m.w}x${m.h}` : m.w ? `${m.w}w` : '—';
  c.querySelector('.size').textContent = size(m);
  c.classList.toggle('sel', state.selected.has(it.key));
  const now = state.onScreen.has(it.url);
  c.classList.toggle('now', now);
  c.querySelector('.b.now').hidden = !now;
}

// ---------- list ----------
function visible() {
  let list = state.items.filter((it) => state.type === 'all' || it.type === state.type);
  if (state.min) {
    list = list.filter((it) => {
      const m = M(it);
      const s = Math.max(m.w, m.h);
      return !s || s >= state.min; // unknown sizes stay until measured
    });
  }
  if (state.sort === 'largest') {
    list = list.slice().sort((a, b) => (M(b).bytes || 0) - (M(a).bytes || 0) || M(b).w * M(b).h - M(a).w * M(a).h);
  }
  // whatever you're looking at right now always comes first
  const now = list.filter((i) => state.onScreen.has(i.url));
  return now.length ? [...now, ...list.filter((i) => !state.onScreen.has(i.url))] : list;
}

function render() {
  const list = visible();
  const n = state.items.length;
  const vids = state.items.filter((i) => i.type === 'video').length;
  $('#count').textContent = `Found ${n} item${n === 1 ? '' : 's'}` + (vids ? ` · ${vids} video${vids === 1 ? '' : 's'}` : '');
  $('#list').replaceChildren(...list.map(card));
  list.forEach(updateCard);
  $('#empty').hidden = list.length > 0 || !state.emptyText;
  $('#empty').textContent = state.emptyText || '';
  if (!list.length && n && !state.emptyText) {
    $('#empty').hidden = false;
    $('#empty').textContent = 'Nothing matches these filters.';
  }
  const allSel = list.length && list.every((i) => state.selected.has(i.key));
  $('#selectAll').textContent = allSel ? 'Clear' : 'Select all';
  updateFooter();
}

function updateFooter() {
  const k = state.selected.size;
  const b = $('#dlSelected');
  b.disabled = !k;
  b.textContent = k ? `Download ${k} selected` : 'Select items to download';
}

function toggle(key) {
  state.selected.has(key) ? state.selected.delete(key) : state.selected.add(key);
  const it = state.byKey.get(key);
  if (it) updateCard(it);
  render();
}

// ---------- scanning ----------
async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}
const ask = (tabId) => chrome.tabs.sendMessage(tabId, { type: 'scan' }, { frameId: 0 }).catch(() => null);

let scanTimer = 0;
const scanSoon = (ms = 250) => {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(scan, ms);
};

async function scan() {
  const tab = await currentTab();
  if (!tab) return;
  if (tab.id !== state.tabId) {
    state.tabId = tab.id;
    state.selected.clear();
    $('#list').scrollTop = 0;
  }
  let res = await ask(tab.id);
  if (!res) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['extract.js', 'content.js'] });
      res = await ask(tab.id);
    } catch {}
  }
  if (!res?.ok) {
    state.items = [];
    state.emptyText = /^(chrome|edge|about|chrome-extension):/.test(tab.url || '') || (tab.url || '').includes('chromewebstore')
      ? "Chrome doesn't let extensions read this page. Open a normal website."
      : 'Couldn’t read this page yet. Refresh the tab and try again.';
  } else {
    state.items = res.items;
    state.onScreen = new Set(res.onScreen || []);
    // something on screen that the page scan didn't list (e.g. a streamed video): add it
    for (const u of state.onScreen) {
      if (!res.items.some((i) => i.url === u)) state.items.unshift({ key: 'now:' + u.slice(0, 600), type: 'video', url: u, site: res.site });
    }
    state.emptyText = res.items.length ? '' : 'No images or videos found on this page yet. Scroll a little, then press refresh.';
  }
  state.byKey = new Map(state.items.map((i) => [i.key, i]));
  for (const k of [...state.selected]) if (!state.byKey.has(k)) state.selected.delete(k);
  for (const k of [...cards.keys()]) if (!state.byKey.has(k)) cards.delete(k);
  render();
}

// ---------- downloading ----------
let toastTimer = 0;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 3500);
}

async function download(items) {
  if (!items.length) return;
  toast(`Downloading ${items.length} file${items.length === 1 ? '' : 's'}…`);
  const payload = items.map(({ key, type, url, alts, site, name, segments }) => ({ key, type, url, alts, site, name, segments }));
  const r = await chrome.runtime
    .sendMessage({ type: 'download', items: payload })
    .catch((e) => ({ ok: 0, failed: items.length, errors: [String(e?.message || e)] }));
  toast(
    r.failed
      ? `Saved ${r.ok}, ${r.failed} failed${r.errors?.[0] ? ` (${r.errors[0]})` : ''}`
      : `Saved ${r.ok} file${r.ok === 1 ? '' : 's'} to Downloads/Grab ✓`
  );
}

// ---------- controls ----------
$('#refresh').addEventListener('click', () => scan());
$('#selectAll').addEventListener('click', () => {
  const list = visible();
  const allSel = list.length && list.every((i) => state.selected.has(i.key));
  for (const i of list) allSel ? state.selected.delete(i.key) : state.selected.add(i.key);
  render();
});
$('#typeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.type = b.dataset.type;
  for (const x of $('#typeSeg').children) x.classList.toggle('on', x === b);
  render();
});
$('#minSize').addEventListener('change', (e) => {
  state.min = Number(e.target.value);
  render();
});
$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  render();
});
$('#layout').addEventListener('click', () => {
  const grid = $('#list').classList.toggle('grid');
  try { localStorage.setItem('grab.grid', grid ? '1' : ''); } catch {}
});
try { if (localStorage.getItem('grab.grid')) $('#list').classList.add('grid'); } catch {}

$('#dlSelected').addEventListener('click', () => {
  const items = state.items.filter((i) => state.selected.has(i.key));
  download(items);
});

$('#settingsBtn').addEventListener('click', () => ($('#settings').hidden = !$('#settings').hidden));
chrome.storage.sync.get({ overlay: true }).then((s) => ($('#overlayToggle').checked = s.overlay));
$('#overlayToggle').addEventListener('change', (e) => chrome.storage.sync.set({ overlay: e.target.checked }));

// ---------- keep in sync with the browser ----------
chrome.tabs.onActivated.addListener(() => scanSoon(100));
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === state.tabId && (info.status === 'complete' || info.url)) scanSoon(700);
});
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'media-updated' && sender.tab?.id === state.tabId) scanSoon(300);
});

scan();
