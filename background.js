importScripts('extract.js'); // reads media out of post data (also used for pasted links)
importScripts('ytcommon.js', 'youtube.js'); // YouTube support (needs the Grab helper app) @strip-line:youtube

// Grab – background service worker.
// Adds the Referer header the CDNs expect, saves files, and handles the keyboard shortcut.

const NO_TAB = -1; // requests made by the extension itself (panel, offscreen page)

const refererRule = (id, referer, domains) => ({
  id,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    requestHeaders: [{ header: 'referer', operation: 'set', value: referer }],
  },
  condition: { requestDomains: domains, tabIds: [NO_TAB] },
});

async function setup() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }); // the icon opens the popup
  } catch {}
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1, 2, 3, 4],
      addRules: [
        refererRule(1, 'https://www.tiktok.com/', [
          'tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com',
          'tiktokv.com', 'tiktokv.us', 'byteoversea.com', 'ibyteimg.com', 'muscdn.com',
        ]),
        refererRule(2, 'https://www.instagram.com/', ['cdninstagram.com', 'fbcdn.net']),
        refererRule(3, 'https://x.com/', ['twimg.com']),
        refererRule(4, 'https://www.linkedin.com/', ['licdn.com']),
      ],
    });
  } catch (e) {
    console.warn('Grab: could not set header rules', e);
  }
}

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
setup();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return;
  if (msg.type === 'download') {
    downloadAll(Array.isArray(msg.items) ? msg.items : []).then(sendResponse);
    return true; // async response
  }
  if (msg.type === 'resolve-link') {
    resolveLink(String(msg.url || ''), { allowTab: msg.allowTab !== false }).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
});

// ---------- pasted links ----------
// Order of attempts – a new tab is the LAST resort and only if the caller allows it (allowTab):
//   1. the post is already open in a tab  -> read it from there
//   2. X posts                            -> X's public embed data
//   3. Instagram posts                    -> Instagram's own post data, through any open Instagram tab (your login)
//   4. otherwise                          -> a quiet background tab (same window, never focused), closed afterwards
// The result is also kept for 2 minutes in case the popup was closed meanwhile.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function resolveLink(raw, opts = {}) {
  const result = await lookupLink(raw, opts);
  if (result.ok) {
    chrome.storage.session.set({ linkResult: { url: raw, items: result.items, site: result.site, at: Date.now() } }).catch(() => {});
  }
  return result;
}

async function readXPost(url) {
  const id = (url.pathname.match(/\/status\/(\d+)/) || [])[1];
  if (!id) return null;
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`);
  if (!res.ok) return null;
  const items = GrabExtract.walk(await res.json()).filter((i) => i.postCode === id);
  items.sort((a, b) => (b.type === 'video') - (a.type === 'video')); // the video first
  return items;
}

// A short id for the post a link points at, so "is this post already open?" can be answered
function postKey(url) {
  const h = url.hostname, p = url.pathname;
  let m;
  if (/(^|\.)instagram\.com$/.test(h)) return (m = p.match(/\/(?:p|reels?|tv)\/([\w-]+)/)) && 'ig:' + m[1];
  if (/(^|\.)tiktok\.com$/.test(h)) return (m = p.match(/\/(?:video|photo)\/(\d+)/)) && 'tt:' + m[1];
  if (/(^|\.)(x|twitter)\.com$/.test(h)) return (m = p.match(/\/status\/(\d+)/)) && 'x:' + m[1];
  if (/(^|\.)linkedin\.com$/.test(h)) return (m = url.href.match(/activity[-:](\d{10,})/)) && 'li:' + m[1];
  return null;
}

const SUPPORTED_PAGES = ['*://*.instagram.com/*', '*://*.tiktok.com/*', '*://*.x.com/*', '*://*.twitter.com/*', '*://*.linkedin.com/*'];

// Instagram's own data for a post (all slides, video, full size), asked from here when no Instagram tab can do it
async function readInstagramPost(code) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let n = 0n;
  for (const c of code) {
    const i = A.indexOf(c);
    if (i < 0) return [];
    n = n * 64n + BigInt(i);
  }
  const res = await fetch(`https://www.instagram.com/api/v1/media/${n}/info/`, {
    credentials: 'include',
    headers: { 'x-ig-app-id': '936619743392459' },
  });
  if (!res.ok) return [];
  return GrabExtract.walk(await res.json()).filter((i) => i.postCode === code);
}

async function lookupLink(raw, opts = {}) {
  const allowTab = opts.allowTab !== false;
  let url;
  try {
    url = new URL(raw.trim().match(/https?:\/\/\S+/)?.[0] || raw.trim());
    if (!/^https?:$/.test(url.protocol)) throw 0;
  } catch {
    return { ok: false, error: "That doesn't look like a link. Copy the post's link (Share → Copy link) and paste it here." };
  }
  // @strip-start:youtube
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)) {
    return { ok: false, error: "That YouTube link isn't a single video (it may be a channel, playlist or the home page). Open the video and paste its link." };
  }
  // @strip-end:youtube

  // Builds without access to every site (the store version) can only read the supported sites
  const everywhere = (chrome.runtime.getManifest().host_permissions || []).includes('<all_urls>');
  if (!everywhere && !/(^|\.)(instagram\.com|tiktok\.com|x\.com|twitter\.com|linkedin\.com)$/.test(url.hostname)) {
    return { ok: false, error: "Grab reads links from TikTok, Instagram, X and LinkedIn. For another site, open the page and click the Grab icon." };
  }

  const key = postKey(url);

  // 1) the post is already open in a tab: read it from there – nothing new opens
  if (key) {
    const open = (await chrome.tabs.query({ url: SUPPORTED_PAGES }).catch(() => [])).find((t) => {
      try { return postKey(new URL(t.url)) === key; } catch { return false; }
    });
    if (open) {
      for (let i = 0; i < 6; i++) {
        const res = await chrome.tabs.sendMessage(open.id, { type: 'link-items' }, { frameId: 0 }).catch(() => null);
        if (res?.items?.length) return { ok: true, items: res.items, site: res.site };
        await sleep(700);
      }
    }
  }

  if (/(^|\.)(x|twitter)\.com$/.test(url.hostname)) {
    try {
      const items = await readXPost(url);
      if (items?.length) return { ok: true, items, site: 'x' };
    } catch {}
    // not public (or the embed service changed): fall through and read the page itself
  }

  // 3) Instagram: ask Instagram for the post – through an open Instagram tab (it has your login), else from here
  if (/(^|\.)instagram\.com$/.test(url.hostname) && key) {
    const code = key.slice(3);
    const tabs = await chrome.tabs.query({ url: '*://*.instagram.com/*' }).catch(() => []);
    for (const t of tabs.slice(0, 3)) {
      const res = await chrome.tabs.sendMessage(t.id, { type: 'ig-post', code }, { frameId: 0 }).catch(() => null);
      if (res?.items?.length) return { ok: true, items: res.items, site: 'instagram' };
    }
    try {
      const items = await readInstagramPost(code);
      if (items.length) return { ok: true, items, site: 'instagram' };
    } catch {}
  }

  if (!allowTab) {
    return { ok: false, code: 'needs-tab', error: 'This link has to be opened in a background tab to be read.' };
  }

  const tab0 = await chrome.tabs.create({ url: url.href, active: false });
  const tabId = tab0.id;
  const started = Date.now();
  try {
    while (Date.now() - started < 30000) {
      await sleep(1200);
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return { ok: false, error: 'The page was closed before Grab could read it.' };
      const res = await chrome.tabs.sendMessage(tabId, { type: 'link-items' }, { frameId: 0 }).catch(() => null);
      if (res?.items?.length) return { ok: true, items: res.items, site: res.site };
      // after a while, settle for the page's preview video/image
      if (Date.now() - started > 12000 && res?.fallback?.length) return { ok: true, items: res.fallback, site: res.site, fallback: true };
    }
    return {
      ok: false,
      error: "Couldn't find a video or photo at that link. Check it's a link to a single post, and that you're signed in to that site in Chrome.",
    };
  } finally {
    chrome.tabs.remove(tabId).catch(() => {});
  }
}

// ---------- keyboard shortcut: save what you're watching ----------

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'download-current') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  // @strip-start:youtube
  if (isYouTubeVideoUrl(tab.url)) return ytQuickDownload(tab);
  if (/^https?:\/\/([\w-]+\.)?youtube\.com\//.test(tab.url || '')) {
    return chrome.tabs.sendMessage(tab.id, { type: 'toast', text: 'Grab: open a video first – or hover a thumbnail and press Download.' }).catch(() => {});
  }
  // @strip-end:youtube
  const tell = (text) => chrome.tabs.sendMessage(tab.id, { type: 'toast', text }).catch(() => {});
  let res = await chrome.tabs.sendMessage(tab.id, { type: 'current' }, { frameId: 0 }).catch(() => null);
  if (!res) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['extract.js', 'content.js'] });
      res = await chrome.tabs.sendMessage(tab.id, { type: 'current' }, { frameId: 0 }).catch(() => null);
    } catch {}
  }
  if (!res?.items?.length) return tell('Grab: no video or photo on screen to save.');
  tell(`Grab: saving ${res.items.length > 1 ? res.items.length + ' files' : 'this ' + res.items[0].type}…`);
  const r = await downloadAll(res.items);
  tell(r.failed ? `Grab: download failed${r.errors[0] ? ' – ' + r.errors[0] : ''}` : `Saved to Downloads/Grab ✓`);
});

// ---------- downloading ----------

async function downloadAll(items) {
  const result = { ok: 0, failed: 0, errors: [], ids: [] };
  const queue = items.filter((i) => i && i.url);
  const worker = async () => {
    while (queue.length) {
      const item = queue.shift();
      try {
        const id = await downloadOne(item);
        if (id) result.ids.push(id);
        result.ok++;
      } catch (e) {
        result.failed++;
        result.errors.push(String(e?.message || e));
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return result;
}

async function downloadOne(item) {
  const base = `Grab/${safe(item.site || 'web')}/${safe(item.name || nameFromUrl(item.url))}`;
  const guessExt = extFromUrl(item.url) || (item.type === 'video' ? 'mp4' : 'jpg');

  if (item.url.startsWith('data:')) {
    const mime = item.url.slice(5).split(/[;,]/)[0];
    return saveAndWait(item.url, `${base}.${EXT[mime] || guessExt}`);
  }

  // Save dialog + a CDN that serves files publicly (X, Instagram): hand Chrome the link
  // straight away so the dialog opens instantly and Chrome shows its own progress.
  if (item.saveAs && !item.segments && isPublicCdn(item.url)) {
    try {
      return await saveAndWait(item.url, `${base}.${guessExt}`, true);
    } catch (e) {
      if (/USER_CANCELED/i.test(e.message)) throw e; // you closed the dialog
      // otherwise fall through and fetch it ourselves
    }
  }

  // Preferred path: fetch in the offscreen page (sends cookies + Referer), then save the blob.
  let fetched;
  try {
    await ensureOffscreen();
    fetched = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'fetch',
      urls: [item.url, ...(item.alts || [])],
      segments: item.segments,
    });
  } catch (e) {
    fetched = { ok: false, error: String(e?.message || e) };
  }

  if (fetched?.ok) {
    const ext = EXT[fetched.mime] || guessExt;
    try {
      return await saveAndWait(fetched.blobUrl, `${base}.${ext}`, item.saveAs);
    } finally {
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', blobUrl: fetched.blobUrl }).catch(() => {});
    }
    return;
  }

  // Fallback: let Chrome download the URL directly.
  try {
    return await saveAndWait(item.url, `${base}.${guessExt}`, item.saveAs);
  } catch (e) {
    throw new Error(fetched?.error || e.message);
  }
}

async function saveAndWait(url, filename, saveAs = false) {
  const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: !!saveAs });
  await waitForDownload(id, saveAs ? 30 * 60 * 1000 : undefined);
  return id;
}

function waitForDownload(id, timeout = 5 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const finish = (err) => {
      chrome.downloads.onChanged.removeListener(listener);
      clearTimeout(timer);
      err ? reject(new Error(err)) : resolve();
    };
    const listener = (d) => {
      if (d.id !== id || !d.state) return;
      if (d.state.current === 'complete') finish();
      else if (d.state.current === 'interrupted') finish(d.error?.current || 'download interrupted');
    };
    chrome.downloads.onChanged.addListener(listener);
    const timer = setTimeout(() => finish(), timeout);
    chrome.downloads.search({ id }).then(([d]) => {
      if (d?.state === 'complete') finish();
      else if (d?.state === 'interrupted') finish(d.error || 'download interrupted');
    });
  });
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Fetch media with the headers the site expects and save it as a file.',
      })
      .catch((e) => {
        if (!String(e).includes('single offscreen')) throw e;
      })
      .finally(() => (creatingOffscreen = null));
  }
  await creatingOffscreen;
}

// ---------- names ----------

const EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v',
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/heic': 'heic', 'image/svg+xml': 'svg',
};

function isPublicCdn(url) {
  try {
    return /(^|\.)(twimg\.com|cdninstagram\.com|fbcdn\.net)$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function extFromUrl(url) {
  try {
    const fmt = new URL(url).searchParams.get('format'); // pbs.twimg.com/media/X?format=png
    if (fmt && /^(jpe?g|png|webp)$/i.test(fmt)) return fmt.toLowerCase().replace('jpeg', 'jpg');
  } catch {}
  try {
    const m = new URL(url).pathname.match(/\.(jpe?g|png|webp|gif|avif|heic|svg|mp4|webm|mov|m4v)$/i);
    return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : '';
  } catch {
    return '';
  }
}

function nameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
    return last.replace(/\.[a-z0-9]{2,5}$/i, '') || 'file';
  } catch {
    return 'file';
  }
}

function safe(s) {
  return String(s).replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^[._]+/, '').slice(0, 80) || 'file';
}
