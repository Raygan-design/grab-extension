// Grab – content script (every page).
//  1. Answers the side panel's "scan" request with every image/video on the page.
//  2. On Instagram / TikTok (and any page with a plain video) shows a Download button on hover.
(() => {
  const alive = () => {
    try { return !!chrome.runtime?.id; } catch { return false; }
  };
  // Skip if a live copy is already running (a stale copy from before an extension reload doesn't count).
  if (window.__grabAlive && window.__grabAlive()) return;
  window.__grabAlive = alive;

  const host = location.hostname;
  const SITE =
    /(^|\.)instagram\.com$/.test(host) ? 'instagram'
    : /(^|\.)tiktok\.com$/.test(host) ? 'tiktok'
    : /(^|\.)(x|twitter)\.com$/.test(host) ? 'x'
    : /(^|\.)linkedin\.com$/.test(host) ? 'linkedin'
    : /(^|\.)youtube\.com$/.test(host) ? 'youtube' // @strip-line:youtube
    : 'web';
  const WEB_FOLDER = host.replace(/^www\./, '') || 'web';

  // ---------- media found by the page hook ----------
  const hooked = new Map(); // key -> item, in arrival order
  const byPath = new Map(); // file path (any size of a picture) -> the best item for it
  let notifyTimer = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function indexItem(it) {
    for (const u of [it.url, it.poster, ...(it.variants || [])]) {
      if (u && !/^(blob|data):/.test(u)) byPath.set(normKey(u), it);
    }
  }

  function addHooked(items, notify = true) {
    let added = 0;
    for (const it of items || []) {
      if (it && it.key && it.url && !hooked.has(it.key)) {
        hooked.set(it.key, it);
        indexItem(it);
        added++;
      }
    }
    if (added && notify && !notifyTimer && alive()) {
      notifyTimer = setTimeout(() => {
        notifyTimer = 0;
        chrome.runtime.sendMessage({ type: 'media-updated' }).catch(() => {});
      }, 800);
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.__grab === 'media') addHooked(e.data.items);
  });
  if (SITE !== 'web') window.postMessage({ __grab: 'hello' }, '*');

  // Data the site embedded in the HTML. Each <script> is read once (remembered), so asking again is free.
  const seenScripts = new WeakSet();
  function ensureEmbedded() {
    const sel =
      SITE === 'instagram' ? 'script[type="application/json"]'
      : SITE === 'tiktok' ? 'script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE, script#__NEXT_DATA__'
      : null;
    if (!sel || document.readyState === 'loading') return; // still streaming in: don't read half a script
    const fresh = [];
    for (const sc of document.querySelectorAll(sel)) {
      if (seenScripts.has(sc)) continue;
      seenScripts.add(sc);
      const t = sc.textContent;
      if (t && t.length > 100) try { fresh.push(...GrabExtract.fromText(t)); } catch {}
    }
    if (fresh.length) addHooked(fresh, false);
  }
  if (SITE === 'instagram' || SITE === 'tiktok') {
    // have the page's data ready before you ever point at anything
    document.addEventListener('DOMContentLoaded', ensureEmbedded);
    window.addEventListener('load', ensureEmbedded);
  }

  // ---------- generic page scan ----------
  const abs = (u) => {
    try { return new URL(u, location.href).href; } catch { return ''; }
  };

  function bestFromSrcset(ss) {
    let best = null;
    for (const part of String(ss || '').split(/,\s+/)) {
      const [u, d = ''] = part.trim().split(/\s+/);
      if (!u) continue;
      const n = parseFloat(d) || 1;
      const isW = /w$/i.test(d);
      const score = isW ? n : n * 1000;
      if (!best || score > best.score) best = { url: u, score, width: isW ? n : 0 };
    }
    return best;
  }

  const directSrc = (v) =>
    [v.currentSrc, v.src, ...[...v.querySelectorAll('source')].map((s) => s.src)].find((s) => s && /^https?:/.test(s)) || '';

  function scanGeneric() {
    const out = [];
    const site = SITE === 'web' ? WEB_FOLDER : SITE;
    const add = (type, raw, extra = {}) => {
      const url = abs(raw);
      if (!url || !/^(https?:|data:image\/)/.test(url)) return;
      if (url.startsWith('data:') && url.length < 3000) return; // tiny inline icons
      if (/\.svg(\?|$)/i.test(url)) return;
      out.push({ key: 'g:' + url.slice(0, 600), type, url, site, ...extra });
    };

    for (const img of document.images) {
      const sources = [img.srcset && bestFromSrcset(img.srcset)];
      if (img.parentElement?.tagName === 'PICTURE') {
        for (const s of img.parentElement.querySelectorAll('source[srcset]')) sources.push(bestFromSrcset(s.srcset));
      }
      const best = sources.filter(Boolean).sort((a, b) => b.score - a.score)[0];
      add('image', best?.url || img.currentSrc || img.src, best?.width ? { width: best.width } : {});
    }
    for (const v of document.querySelectorAll('video')) {
      const src = directSrc(v);
      if (src) add('video', src, { width: v.videoWidth || undefined, height: v.videoHeight || undefined, poster: v.poster || '' });
      if (v.poster) add('image', v.poster);
    }
    for (const m of document.querySelectorAll('meta[property="og:image"],meta[property="og:image:secure_url"],meta[name="twitter:image"]')) add('image', m.content);
    for (const m of document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"]')) add('video', m.content);
    for (const a of document.querySelectorAll('a[href]')) {
      if (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(a.href)) add('image', a.href);
      else if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(a.href)) add('video', a.href);
    }
    // CSS background images (capped so huge pages stay fast)
    const els = document.body ? document.body.getElementsByTagName('*') : [];
    for (let i = 0; i < els.length && i < 4000; i++) {
      const bg = getComputedStyle(els[i]).backgroundImage;
      if (bg && bg !== 'none') for (const m of bg.matchAll(/url\(["']?(.*?)["']?\)/g)) add('image', m[1]);
    }
    return out;
  }

  // Instagram/TikTok serve the same file from many hosts and sizes: compare by path.
  const CDN = /cdninstagram|fbcdn|tiktokcdn|tiktokv|ibyteimg|byteoversea|muscdn|twimg|licdn/;
  function normKey(url) {
    try {
      const u = new URL(url);
      return CDN.test(u.hostname) ? 'cdn:' + u.pathname : u.href;
    } catch {
      return url;
    }
  }

  // ---------- Instagram: ask Instagram for a post's original files ----------
  // The page only knows what it has loaded so far; this asks for the whole post (every carousel slide,
  // the video, full size) using your own login, about half a second per post, remembered afterwards.
  const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const IG_APP_ID = '936619743392459';
  const igPosts = new Map(); // post code -> { promise, at, ok, cool }

  function igPk(code) {
    let n = 0n;
    for (const c of code) {
      const i = IG_ALPHABET.indexOf(c);
      if (i < 0) return '';
      n = n * 64n + BigInt(i);
    }
    return n.toString();
  }

  function igPost(code) {
    const have = igPosts.get(code);
    if (have && (have.ok || Date.now() - have.at < have.cool)) return have.promise;
    const entry = { at: Date.now(), ok: false, cool: 60000 };
    entry.promise = (async () => {
      const pk = igPk(code);
      if (!pk) return [];
      const res = await fetch(`/api/v1/media/${pk}/info/`, { credentials: 'include', headers: { 'x-ig-app-id': IG_APP_ID } });
      if (res.status === 429) entry.cool = 5 * 60000; // asked too much: back off
      if (!res.ok) return [];
      const items = GrabExtract.walk(await res.json()).filter((i) => i.postCode === code);
      if (items.length) {
        entry.ok = true;
        addHooked(items, false);
      }
      return items;
    })().catch(() => []);
    igPosts.set(code, entry);
    return entry.promise;
  }

  const prefetched = new WeakSet();
  // as soon as you point at a picture or video, start fetching its post so the click is instant
  function prefetchFor(el) {
    if (prefetched.has(el)) return;
    prefetched.add(el);
    setTimeout(() => {
      if (target !== el) return; // you already moved on
      ensureEmbedded();
      const code = igCode(el);
      if (!code) return;
      if (el.tagName === 'IMG') {
        if ([el.currentSrc, el.src].some((u) => u && byPath.has(normKey(u)))) return; // already known
      } else if ([...hooked.values()].some((i) => i.postCode === code && i.type === 'video')) {
        return;
      }
      igPost(code);
    }, 90);
  }

  // the best picture address for an <img> on any site (full-size link, lazy-load attributes, biggest srcset entry)
  function bestImageUrl(img) {
    const link = img.closest('a[href]');
    if (link && /\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i.test(link.href) && !/\.svg/i.test(link.href)) return link.href;
    // lazy-loading sites keep the real picture in a data- attribute while src is a placeholder
    for (const attr of ['data-original', 'data-full', 'data-large', 'data-hires', 'data-zoom-src', 'data-full-url', 'data-src', 'data-lazy-src', 'data-lazy']) {
      const v = img.getAttribute(attr);
      if (v) {
        const u = abs(v); // relative paths work too
        if (/^https?:/.test(u)) return u;
      }
    }
    const sets = [img.srcset, img.getAttribute('data-srcset')];
    if (img.parentElement?.tagName === 'PICTURE') {
      sets.push(...[...img.parentElement.querySelectorAll('source[srcset]')].map((x) => x.srcset));
    }
    let best = null;
    for (const set of sets) {
      const b = set && bestFromSrcset(set);
      if (b && (!best || b.score > best.score)) best = b;
    }
    return abs(best?.url || img.currentSrc || img.src || img.getAttribute('data-src') || '');
  }

  function scan() {
    ensureEmbedded();
    const list = [];
    const seen = new Set();
    const push = (it) => {
      const k = normKey(it.url);
      if (seen.has(k)) return;
      seen.add(k);
      if (it.poster) seen.add(normKey(it.poster));
      list.push(it);
    };
    [...hooked.values()].reverse().forEach(push); // newest first
    scanGeneric().forEach(push);
    return list.slice(0, 800);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const fail = (e) => sendResponse({ ok: false, error: String(e) });
    if (msg?.type === 'current') {
      currentAsync().then((items) => sendResponse({ ok: true, site: SITE, title: document.title, items }), fail);
      return true;
    }
    if (msg?.type === 'toast') return toast(msg.text);
    if (msg?.type === 'link-items') {
      linkItems().then((r) => sendResponse({ ok: true, site: SITE, ...r }), fail);
      return true;
    }
    if (msg?.type === 'ig-post') {
      // the background asks an open Instagram tab to fetch a post (this page has your login)
      if (SITE !== 'instagram') return sendResponse({ ok: false });
      igPost(String(msg.code || '')).then((items) => sendResponse({ ok: true, site: SITE, items }), fail);
      return true;
    }
    if (msg?.type !== 'scan') return;
    (async () => {
      let onScreen = [];
      try {
        const cur = await Promise.race([currentAsync(), sleep(800).then(() => [])]);
        onScreen = cur.map((i) => i.url);
      } catch {}
      sendResponse({ ok: true, site: SITE, url: location.href, title: document.title, items: scan(), onScreen });
    })().catch(fail);
    return true;
  });

  // ---------- on-page Download button ----------
  let overlayOn = true;
  let overlayImages = true; // also show the button on pictures on other websites
  chrome.storage.sync.get({ overlay: true, overlayImages: true }).then((s) => {
    overlayOn = s.overlay;
    overlayImages = s.overlayImages;
  }, () => {});
  chrome.storage.onChanged.addListener((c) => {
    if (c.overlay) {
      overlayOn = c.overlay.newValue;
      if (!overlayOn) hide();
    }
    if (c.overlayImages) overlayImages = c.overlayImages.newValue;
  });

  let hostEl, btn, label, toastEl, target = null, raf = 0, hideTimer = 0, toastTimer = 0;
  let lastShown = null; // the picture/video you last pointed at – the popup shows this one

  function ui() {
    if (hostEl) return;
    hostEl = document.createElement('grab-overlay');
    hostEl.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    const root = hostEl.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .btn{position:fixed;display:none;transform:translateX(-100%);align-items:center;gap:6px;
          font:600 12px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;color:#fff;
          background:rgba(15,15,15,.82);border:1px solid rgba(255,255,255,.22);border-radius:999px;
          padding:8px 12px 8px 10px;cursor:pointer;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
          box-shadow:0 4px 14px rgba(0,0,0,.35);transition:background .15s}
        .btn:hover{background:#0d9488;border-color:#0d9488}
        .btn svg{width:14px;height:14px;flex:none}
        .toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);max-width:min(420px,90vw);
          font:500 13px/1.35 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:#fff;background:#111;
          border:1px solid #333;border-radius:10px;padding:10px 14px;box-shadow:0 8px 24px rgba(0,0,0,.4);
          opacity:0;transition:opacity .2s;pointer-events:none}
        .toast.on{opacity:1}
      </style>
      <div class="btn" role="button" tabindex="0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>
        <span>Download</span>
      </div>
      <div class="toast"></div>`;
    btn = root.querySelector('.btn');
    label = root.querySelector('span');
    toastEl = root.querySelector('.toast');
    (document.body || document.documentElement).appendChild(hostEl);
  }

  // Instagram/TikTok catch clicks at the top of the page and stop them before they reach
  // our button (and their dialogs can sit above it). So Grab listens first – this runs at
  // document_start, before the site's own listeners – and handles any press inside the
  // button's box itself.
  function onButton(e) {
    if (!btn || btn.style.display !== 'flex' || !alive()) return false;
    const r = btn.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick']) {
    window.addEventListener(
      t,
      (e) => {
        if (!onButton(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (t === 'click') onClick(e);
      },
      true
    );
  }

  function toast(text) {
    ui();
    toastEl.textContent = text;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 3500);
  }

  function eligible(el) {
    if (el.tagName === 'VIDEO') return SITE !== 'web' || !!directSrc(el);
    return SITE !== 'web' || overlayImages; // pictures on every site (can be turned off in the popup settings)
  }

  // A video's cover picture / first frame often sits on top of the player (before it plays, while it loads).
  // Pointing at it must mean the video, never the still picture.
  function coverVideo(img) {
    const r = img.getBoundingClientRect();
    if (r.width < 50 || r.height < 50) return null;
    const area = r.width * r.height;
    const src = img.currentSrc || img.src || '';
    let best = null;
    for (const v of document.querySelectorAll('video')) {
      const q = v.getBoundingClientRect();
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left);
      const h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (w <= 0 || h <= 0) continue;
      const overlap = (w * h) / Math.min(area, q.width * q.height || 1);
      const samePoster = !!(v.poster && src && normKey(v.poster) === normKey(src));
      if (samePoster || overlap > 0.6) {
        const score = w * h;
        if (!best || score > best.score) best = { v, score };
      }
    }
    return best?.v || null;
  }

  // The part of an element you can actually see: clipped by the window and by any parent
  // that hides overflow (e.g. the off-screen slides of an Instagram carousel).
  function shownRect(el) {
    const r = el.getBoundingClientRect();
    let l = Math.max(r.left, 0), t = Math.max(r.top, 0);
    let rt = Math.min(r.right, innerWidth), b = Math.min(r.bottom, innerHeight);
    for (let p = el.parentElement; p && p !== document.body && rt > l && b > t; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return null;
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const pr = p.getBoundingClientRect();
        l = Math.max(l, pr.left); t = Math.max(t, pr.top);
        rt = Math.min(rt, pr.right); b = Math.min(b, pr.bottom);
      }
    }
    return rt - l > 1 && b - t > 1 ? { left: l, top: t, right: rt, bottom: b, width: rt - l, height: b - t } : null;
  }

  // @strip-start:youtube
  // ---- YouTube: the file can't be read from the page, so the button hands the video's
  // link to Grab's popup (quality choices + download through the helper app).
  let ytTargetUrl = '';
  const ytIsVideo = (href) => {
    try {
      const u = new URL(href, location.href);
      if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
      if (u.pathname === '/watch') return u.searchParams.has('v');
      return /^\/(shorts|live)\/[\w-]{6,}/.test(u.pathname);
    } catch {
      return false;
    }
  };
  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

  function pickYouTube(x, y) {
    if (!hostEl?.isConnected) hostEl = null;
    const under = document.elementFromPoint(x, y);
    if (under === hostEl) return clearTimeout(hideTimer); // the cursor is on our own button
    let hit = null;
    if (under) {
      // the player on a video / Shorts page
      if (ytIsVideo(location.href) && under.closest('#movie_player, ytd-shorts, #shorts-player')) {
        const v = document.querySelector('#movie_player video, ytd-shorts video, video.html5-main-video');
        const r = v && shownRect(v);
        if (r && r.width > 160 && inside(r, x, y)) hit = { el: v, r, url: location.href };
      }
      // a video thumbnail in a list: home, search, channel, "up next", Shorts shelf
      if (!hit) {
        const a = under.closest('a[href*="/watch"], a[href*="/shorts/"]');
        const media = a?.querySelector('img, video');
        if (a && media && ytIsVideo(a.getAttribute('href'))) {
          const r = shownRect(media);
          if (r && r.width >= 120 && r.height >= 60 && inside(r, x, y)) {
            hit = { el: media, r, url: new URL(a.getAttribute('href'), location.href).href };
          }
        }
      }
    }
    if (hit) {
      clearTimeout(hideTimer);
      ytTargetUrl = hit.url;
      show(hit.el, hit.r);
    } else if (target) {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 300);
    }
  }
  // @strip-end:youtube

  function pick(x, y) {
    if (SITE === 'youtube') return pickYouTube(x, y); // @strip-line:youtube
    if (!hostEl?.isConnected) hostEl = null;
    let best = null;
    for (const el of document.querySelectorAll('video, img')) {
      const raw = el.getBoundingClientRect();
      const min = SITE === 'web' && el.tagName === 'IMG' ? 200 : 160; // ordinary websites: skip small icons/thumbnails
      if (raw.width < min || raw.height < min) continue;
      if (x < raw.left || x > raw.right || y < raw.top || y > raw.bottom) continue;
      let el2 = el;
      if (el.tagName === 'IMG') {
        const cv = coverVideo(el);
        if (cv) el2 = cv; // the picture is just this video's cover: treat it as the video
      }
      if (!eligible(el2)) continue;
      const r = shownRect(el2);
      if (!r || r.width < 120 || r.height < 120) continue;
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const a = r.width * r.height;
      const score = (el2.tagName === 'VIDEO' ? 0 : 1e9) + a; // prefer videos, then the smallest box
      if (!best || score < best.score) best = { el: el2, r, score };
    }
    if (best) {
      clearTimeout(hideTimer);
      show(best.el, best.r);
    } else if (target) {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, 300);
    }
  }

  function show(el, r = shownRect(el)) {
    if (!r) return hide();
    ui();
    target = el;
    lastShown = { el, at: Date.now() };
    if (SITE === 'instagram') prefetchFor(el);
    btn.style.top = Math.max(8, r.top + 12) + 'px';
    // @strip-start:youtube
    if (SITE === 'youtube') {
      // top-left: YouTube puts its own "Watch later" icons in the top-right of thumbnails
      btn.style.left = Math.max(8, r.left + 12) + 'px';
      btn.style.transform = 'none';
    } else {
    // @strip-end:youtube
      btn.style.left = Math.min(innerWidth - 8, r.right - 12) + 'px';
      btn.style.transform = '';
    // @strip-start:youtube
    }
    // @strip-end:youtube
    btn.style.display = 'flex';
  }

  function hide() {
    target = null;
    if (btn) btn.style.display = 'none';
  }

  document.addEventListener(
    'mousemove',
    (e) => {
      if (!alive()) {
        hostEl?.remove();
        return;
      }
      if (!overlayOn || raf) return;
      const { clientX: x, clientY: y } = e;
      raf = requestAnimationFrame(() => {
        raf = 0;
        pick(x, y);
      });
    },
    { capture: true, passive: true }
  );
  document.addEventListener('scroll', () => target && show(target), { capture: true, passive: true });

  function igCode(el) {
    // grid tile / media inside a link, else the post's own link in its <article>, else the page address
    const a = el.closest('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"], a[href*="/tv/"]')
      || el.closest('article')?.querySelector('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]');
    const src = a?.getAttribute('href') || location.pathname;
    return (src.match(/\/(?:p|reels?|tv)\/([\w-]+)/) || [])[1] || '';
  }

  // Find which post a player belongs to by looking at the page around it: walk up from the
  // video and take the smallest block whose HTML mentions exactly one known post
  // (its ID in a link/attribute, or its cover image).
  function matchByHtml(el, items) {
    if (!items.length) return [];
    const strong = items.map((i) => {
      const t = [String(i.postCode || '')];
      try { if (i.poster) t.push(new URL(i.poster).pathname.split('/').pop().split('~')[0].split('.')[0]); } catch {}
      return t.filter((x) => x.length >= 6);
    });
    const found = searchUp(el, items, strong);
    if (found.length) return found;
    // ads and suggested posts have no post link – only the account's profile link
    return searchUp(el, items, items.map((i) => (i.author ? [`href="/${i.author}/"`, `href="/${i.author}"`] : [])));
  }

  function searchUp(el, items, tokens) {
    let node = el;
    for (let depth = 0; node && node !== document.documentElement && depth < 18; depth++, node = node.parentElement) {
      const html = node.outerHTML;
      if (html.length > 3e6) break;
      const hits = new Set();
      items.forEach((it, i) => {
        if (tokens[i].some((t) => html.includes(t))) hits.add(it.postCode || it.key);
      });
      if (hits.size === 1) {
        const code = [...hits][0];
        return items.filter((i) => (i.postCode || i.key) === code);
      }
      if (hits.size > 1) break; // reached the feed: too many posts
    }
    return [];
  }

  function postIdFrom(el) {
    const scope = el.closest('article, [data-urn], [data-id]') || document;
    const urn = scope.getAttribute?.('data-urn') || scope.getAttribute?.('data-id') || '';
    const href = scope.querySelector?.('a[href*="/status/"]')?.getAttribute('href') || '';
    return (href.match(/\/status\/(\d+)/) || urn.match(/(\d{8,})/) || [])[1] || '';
  }

  function byDuration(el, items) {
    if (!Number.isFinite(el.duration) || !el.duration) return items;
    const m = items.filter((i) => i.duration && Math.abs(i.duration - el.duration) < 1.1);
    return m.length ? m : items;
  }

  async function resolveIg(el) {
    ensureEmbedded();
    const code = igCode(el);
    const name = (c) => GrabExtract.fileName('instagram', '', c || 'media');
    const all = () => [...hooked.values()];
    if (el.tagName === 'IMG') {
      const shown = [el.currentSrc, el.src, el.srcset && bestFromSrcset(el.srcset)?.url].filter(Boolean);
      const find = () => {
        for (const u of shown) {
          const hit = byPath.get(normKey(u));
          if (hit) return hit;
        }
        return null;
      };
      let hit = find();
      if (!hit && code) {
        await Promise.race([igPost(code), sleep(2500)]); // ask Instagram for the post, briefly
        hit = find();
      }
      if (hit) return [hit];
      return [{ type: 'image', url: bestImageUrl(el), site: 'instagram', name: name(code) }]; // what the page shows
    }
    let vids = all().filter((i) => i.type === 'video' && i.postCode === code);
    if (!vids.length && code) {
      await Promise.race([igPost(code), sleep(2500)]);
      vids = all().filter((i) => i.type === 'video' && i.postCode === code);
    }
    if (vids.length > 1 && Number.isFinite(el.duration)) {
      // carousel with several videos: pick the one whose length matches the player
      const byLen = vids.filter((i) => i.duration && Math.abs(i.duration - el.duration) < 0.6);
      if (byLen.length === 1) return byLen;
    }
    if (vids.length) return vids;
    const igVids = all().filter((i) => i.type === 'video');
    const near = matchByHtml(el, igVids);
    if (near.length) return near.length > 1 ? byDuration(el, near) : near;
    const d = directSrc(el);
    if (d) return [{ type: 'video', url: d, site: 'instagram', name: name(code) }];
    // ads and posts without a link: the only loaded video with this player's length
    const same = byDuration(el, igVids);
    return same.length === 1 && same !== igVids ? same : [];
  }

  const resolveAsync = async (el) => (SITE === 'instagram' ? resolveIg(el) : resolve(el));

  function resolve(el) {
    const list = [...hooked.values()];
    const name = (code) => GrabExtract.fileName(SITE === 'web' ? WEB_FOLDER : SITE, '', code || 'media');

    if (SITE === 'tiktok') {
      let id = el.closest('[id^="xgwrapper-"]')?.id.split('-').pop();
      if (!/^\d+$/.test(id || '')) id = (location.pathname.match(/\/(?:video|photo)\/(\d+)/) || [])[1] || '';
      if (el.tagName === 'VIDEO') {
        const h = hooked.get(`tt:${id}:v`);
        if (h) return [h];
        const ttVids = list.filter((i) => i.site === 'tiktok' && i.type === 'video');
        const near = matchByHtml(el, ttVids);
        if (near.length) return near;
        const d = directSrc(el); // TikTok's player streams the clean (no-watermark) file
        if (d) return [{ type: 'video', url: d, site: 'tiktok', name: name(id) }];
        // last resort: the only loaded video with the same length as this player
        const same = byDuration(el, ttVids);
        return same.length === 1 && same !== ttVids ? same : [];
      }
      const url = el.currentSrc || el.src;
      const match = list.find((i) => normKey(i.url) === normKey(url));
      if (match) {
        // photo post: save every slide of it
        const prefix = match.key.replace(/i\d+$/, 'i');
        const slides = list.filter((i) => i.key.startsWith(prefix));
        return slides.length ? slides : [match];
      }
      return [{ type: 'image', url, site: 'tiktok', name: name(id) }];
    }

    if (SITE === 'x' || SITE === 'linkedin') {
      if (el.tagName === 'VIDEO') {
        const vids = list.filter((i) => i.type === 'video' && i.site === SITE);
        if (SITE === 'x') {
          const status = (el.closest('article')?.querySelector('a[href*="/status/"]')?.getAttribute('href') || location.pathname)
            .match(/\/status\/(\d+)/)?.[1];
          const mine = vids.filter((i) => i.postCode === status);
          if (mine.length) return mine.length > 1 ? byDuration(el, mine) : mine;
        }
        if (SITE === 'linkedin') {
          // LinkedIn lists every quality on the player itself
          try {
            const srcs = JSON.parse(el.getAttribute('data-sources') || '[]')
              .filter((s) => s.src && /^https?:/.test(s.src))
              .sort((a, b) => (b['data-bitrate'] || 0) - (a['data-bitrate'] || 0));
            if (srcs.length) return [{ type: 'video', url: srcs[0].src, alts: srcs.slice(1, 3).map((s) => s.src), site: 'linkedin', name: name(postIdFrom(el)) }];
          } catch {}
        }
        if (SITE === 'linkedin') {
          // streamed: the manifest this player loaded has the same length
          const streamed = vids.filter((i) => i.segments);
          const same = byDuration(el, streamed);
          if (same.length && same !== streamed) return [same[same.length - 1]];
          if (streamed.length === 1) return streamed;
        }
        const near = matchByHtml(el, vids);
        if (near.length) return near.length > 1 ? byDuration(el, near) : near;
        const d = directSrc(el);
        if (d) return [{ type: 'video', url: d, site: SITE, name: name(postIdFrom(el)) }];
        const same = byDuration(el, vids);
        return same.length === 1 && same !== vids ? same : [];
      }
      const raw = (el.srcset && bestFromSrcset(el.srcset)?.url) || el.currentSrc || el.src;
      const url = SITE === 'x' ? GrabExtract.xOrig(raw) : raw;
      return url ? [{ type: 'image', url, site: SITE, name: name(postIdFrom(el)) }] : [];
    }

    const d = el.tagName === 'VIDEO' ? directSrc(el) : bestImageUrl(el);
    return d ? [{ type: el.tagName === 'VIDEO' ? 'video' : 'image', url: abs(d), site: WEB_FOLDER }] : [];
  }

  // ---------- pasted links: the media of the post this page shows ----------
  function linkPostId() {
    const p = location.pathname;
    if (SITE === 'instagram') return (p.match(/\/(?:p|reels?|tv)\/([\w-]+)/) || [])[1] || '';
    if (SITE === 'tiktok') return (p.match(/\/(?:video|photo)\/(\d+)/) || [])[1] || '';
    if (SITE === 'x') return (p.match(/\/status\/(\d+)/) || [])[1] || '';
    return '';
  }

  async function linkItems() {
    ensureEmbedded();
    const matching = () => {
      const id = linkPostId();
      return id ? [...hooked.values()].filter((i) => String(i.postCode) === id) : [];
    };
    let items = [];
    if (SITE === 'linkedin') {
      // LinkedIn only loads a video when it plays: start any players (muted)
      for (const v of document.querySelectorAll('video')) {
        v.muted = true;
        v.play?.().catch(() => {});
      }
      items = [...hooked.values()].filter((i) => i.type === 'video');
    } else {
      items = matching();
      if (!items.length && SITE === 'instagram' && linkPostId()) {
        await Promise.race([igPost(linkPostId()), sleep(4000)]);
        items = matching();
      }
    }
    // the page's own preview (og:video / og:image) – used only if nothing better turns up
    const meta = (sel) => document.querySelector(sel)?.content || '';
    const fallback = [];
    const ogVideo = meta('meta[property="og:video:secure_url"]') || meta('meta[property="og:video"]');
    const ogImage = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
    const site = SITE === 'web' ? WEB_FOLDER : SITE;
    if (ogVideo && /^https?:/.test(ogVideo)) fallback.push({ key: 'og:v', type: 'video', url: ogVideo, site, poster: ogImage });
    else if (ogImage) fallback.push({ key: 'og:i', type: 'image', url: SITE === 'x' ? GrabExtract.xOrig(ogImage) : ogImage, site });
    if (SITE === 'web' && !items.length) items = await currentAsync();
    return { items, fallback };
  }

  // ---------- "what am I watching right now?" ----------
  function visibleArea(el) {
    const r = shownRect(el);
    return r ? r.width * r.height : 0;
  }

  // cheap: the part of the box inside the window (ignores clipping by parents)
  function windowArea(el) {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  }

  function currentElement() {
    const el = currentElementRaw();
    return el && el.tagName === 'IMG' ? coverVideo(el) || el : el;
  }

  function currentElementRaw() {
    // 1) the picture or video you were just pointing at
    if (lastShown && Date.now() - lastShown.at < 60000 && lastShown.el.isConnected && visibleArea(lastShown.el) > 120 * 120) {
      return lastShown.el;
    }
    // 2) otherwise the biggest thing on screen: videos first, then pictures (cheap filter before the careful check)
    let best = null;
    for (const v of document.querySelectorAll('video')) {
      if (windowArea(v) < 160 * 160) continue;
      const a = visibleArea(v);
      if (a < 160 * 160) continue;
      const playing = !v.paused && !v.ended && v.readyState > 2;
      const score = a * (playing ? 4 : 1);
      if (!best || score > best.score) best = { el: v, score };
    }
    if (best) return best.el;
    const imgs = [...document.images]
      .map((img) => ({ img, q: windowArea(img) }))
      .filter((x) => x.q >= 200 * 200)
      .sort((a, b) => b.q - a.q)
      .slice(0, 8);
    for (const { img } of imgs) {
      const a = visibleArea(img);
      if (a >= 200 * 200 && (!best || a > best.score)) best = { el: img, score: a };
    }
    return best?.el || null;
  }

  async function currentAsync() {
    if (SITE === 'youtube') return []; // YouTube goes through the helper, never page images @strip-line:youtube
    const el = currentElement();
    if (!el) return [];
    const found = await resolveAsync(el);
    // copies, with what the popup shows filled in when the item came straight from the page
    return found.map((orig) => {
      const it = { ...orig };
      it.key = it.key || 'c:' + it.url.slice(0, 600);
      it.site = it.site || (SITE === 'web' ? WEB_FOLDER : SITE);
      if (el.tagName === 'VIDEO') {
        if (!it.width && el.videoWidth) { it.width = el.videoWidth; it.height = el.videoHeight; }
        if (!it.poster && el.poster) it.poster = el.poster;
      } else if (!it.width && el.naturalWidth) {
        it.width = el.naturalWidth; it.height = el.naturalHeight;
      }
      return it;
    });
  }

  async function onClick(e) {
    e.preventDefault();
    if (!target) return;
    if (!alive()) return toast('Grab was updated – refresh this page.');
    // @strip-start:youtube
    if (SITE === 'youtube') {
      if (!ytTargetUrl) return;
      const r = await chrome.runtime.sendMessage({ type: 'yt-open', url: ytTargetUrl }).catch(() => null);
      if (!r?.ok) toast('Grab: click the Grab icon in the toolbar to finish.');
      return;
    }
    // @strip-end:youtube
    const el = target;
    const wait = setTimeout(() => (label.textContent = 'Finding…'), 250); // only shown if it takes a moment
    let items = [];
    try {
      items = (await resolveAsync(el)).map((i) => ({ ...i, saveAs: true })); // opens the Save dialog
    } finally {
      clearTimeout(wait);
      label.textContent = 'Download';
    }
    if (!items.length) {
      return toast(
        SITE === 'web'
          ? 'Nothing downloadable found here – try the Grab icon in the toolbar.'
          : SITE === 'x' && target?.tagName === 'VIDEO' && target.duration === Infinity
          ? "This is a live broadcast – X doesn't offer it as a file, so it can't be saved."
          : SITE === 'x' && target?.tagName === 'VIDEO' && !target.closest('article')?.querySelector('a[href*="/status/"] time')
          ? "Couldn't find this video's file. If it's a live broadcast replay, X doesn't offer it as a file."
          : "Couldn't match this video yet. Let it play for a second, then try again – or use the Grab icon in the toolbar."
      );
    }
    label.textContent = 'Saving…';
    try {
      const r = await chrome.runtime.sendMessage({ type: 'download', items });
      if (r?.ok && !r.failed) toast(`Saved ${r.ok} file${r.ok > 1 ? 's' : ''} ✓`);
      else if (/USER_CANCELED|canceled/i.test(r?.errors?.[0] || '')) toast('Download cancelled');
      else toast(`Download failed${r?.errors?.[0] ? ': ' + r.errors[0] : ''}`);
    } catch {
      toast('Grab was updated – refresh this page.');
    } finally {
      label.textContent = 'Download';
    }
  }
})();
