// Grab – popup: shows the video (or photo) you're looking at with one Download button.

const $ = (s) => document.querySelector(s);
let tab = null;
let items = [];
let lastIds = [];

const show = (id) => {
  for (const s of ['#loading', '#found', '#none', '#yt', '#setup']) {
    const el = $(s); // some panels don't exist in every build
    if (el) el.hidden = s !== id;
  }
};

function none(title, text, action) {
  $('#none').innerHTML = `<b></b><span></span>`;
  $('#none b').textContent = title;
  $('#none span').textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.className = 'secondary';
    b.style.marginTop = '12px';
    b.textContent = action.label;
    b.addEventListener('click', action.run);
    $('#none').append(b);
  }
  show('#none');
}

const ask = (type) => chrome.tabs.sendMessage(tab.id, { type }, { frameId: 0 }).catch(() => null);

// ---------- paste a link ----------
// @strip-start:clipboard
const SUPPORTED = /(^|\.)(tiktok\.com|instagram\.com|x\.com|twitter\.com|linkedin\.com|youtube\.com|youtu\.be)$/;
const isLink = (s) => {
  try { return SUPPORTED.test(new URL(s.trim()).hostname); } catch { return false; }
};
// @strip-end:clipboard

async function getLink(e) {
  e?.preventDefault();
  const value = $('#link').value.trim();
  if (!value) return $('#link').focus();
  $('#clipHint').hidden = true; // @strip-line:clipboard
  if (isYouTubeVideoUrl(value)) return openYouTube(value); // @strip-line:youtube
  $('#go').disabled = true;
  $('#loading').textContent = 'Reading the link…';
  show('#loading');
  $('#done').hidden = true;
  const lookup = (allowTab) =>
    chrome.runtime.sendMessage({ type: 'resolve-link', url: value, allowTab }).catch((err) => ({ ok: false, error: String(err) }));
  let r = await lookup(false); // first without opening anything: an open page, Instagram's data, X's embed data
  // @strip-start:youtube
  if (!r?.ok && r?.code === 'needs-tab' && /tiktok\.com/i.test(value)) {
    if (await openYouTube(value, { quiet: true })) { // TikTok: the helper app reads it, no tab needed
      $('#go').disabled = false;
      return;
    }
  }
  // @strip-end:youtube
  if (!r?.ok && r?.code === 'needs-tab') {
    $('#loading').textContent = 'Opening the post in a background tab for a moment…';
    r = await lookup(true); // last resort
  }
  $('#go').disabled = false;
  if (!r?.ok) return none('Nothing found', r?.error || 'Something went wrong.');
  items = r.items;
  fromLink = true;
  render();
  chrome.storage.session.remove('linkResult').catch(() => {});
}
let fromLink = false;
$('#linkForm').addEventListener('submit', getLink);

// @strip-start:clipboard
// a link you just copied in another app is filled in for you (you still press Get)
async function prefillFromClipboard() {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text && isLink(text) && text !== tab?.url && !$('#link').value) {
      $('#link').value = text;
      $('#clipHint').hidden = false;
    }
  } catch {}
}
// @strip-end:clipboard

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || '';
  if (!tab?.id || /^(chrome|edge|about|chrome-extension|devtools):/.test(url) || url.includes('chromewebstore.google.com')) {
    $('#all').disabled = true;
    return none('Nothing to grab here', "Chrome doesn't let extensions read this page. Open Instagram, TikTok or any website.");
  }
  // @strip-start:youtube
  if (isYouTubeVideoUrl(url)) return openYouTube(url);
  if (/^https?:\/\/([\w-]+\.)?youtube\.com\//.test(url)) {
    return none('Pick a YouTube video', 'Open a video, or hover a thumbnail and press Download – or paste a link above.');
  }
  // @strip-end:youtube
  let res = await ask('current');
  if (!res) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['extract.js', 'content.js'] });
      res = await ask('current');
    } catch {}
  }
  items = res?.items || [];
  if (!items.length) {
    return none(
      'No video on screen',
      res ? 'Open or scroll to a video and click Grab again – or paste a link above.'
          : 'Refresh the tab, then try again.'
    );
  }
  render(); // nothing is saved until you press Download
}

// @strip-start:youtube
// ---------- YouTube (through the Grab helper app) ----------
const HELPER_CMD = 'bash ~/development/grab-extension/helper/install.sh';
let ytInfo = null, ytUrl = '', ytOpt = null, ytJob = null;
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: String(e?.message || e) }));

const mb = (n) => (n ? (n < 1e9 ? `${Math.max(1, Math.round(n / 1e6))} MB` : `${(n / 1e9).toFixed(1)} GB`) : '');
const clock = (s) => {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};

function showSetup() {
  $('#setupCmd').textContent = HELPER_CMD;
  show('#setup');
}

async function openYouTube(url, { quiet = false } = {}) {
  ytUrl = url;
  $('#all').disabled = false;
  $('#loading').textContent = 'Reading the video…';
  show('#loading');
  const r = await send({ type: 'yt-info', url });
  if (!r?.ok) {
    if (quiet) return false; // the caller has another way
    if (r?.code === 'setup') return showSetup();
    return none("Couldn't read this video", r?.error || 'Something went wrong.', r?.code === 'update' ? { label: 'Update the YouTube engine', run: updateEngine } : null);
  }
  ytInfo = r.info;
  renderYouTube();
  // a download of this video may already be running (you closed and reopened the popup)
  const { jobs = [] } = (await send({ type: 'yt-jobs' })) || {};
  const mine = jobs.filter((j) => j.videoId === ytInfo.videoId).pop();
  if (mine && (['starting', 'downloading', 'finishing'].includes(mine.status) || mine.status === 'done')) {
    ytJob = mine;
    showJob(mine);
  }
  return true;
}

function renderYouTube() {
  const i = ytInfo;
  const p = $('#ytPreview');
  p.replaceChildren();
  if (i.thumbnail) {
    const img = new Image();
    img.src = i.thumbnail;
    p.append(img);
  }
  if (i.duration) p.insertAdjacentHTML('beforeend', `<span class="len">${clock(i.duration)}</span>`);
  $('#ytTitle').textContent = i.title;
  $('#ytChips').innerHTML = i.uploader ? `<span class="chip">${i.uploader.replace(/[<>&]/g, '')}</span><span class="chip hq">${(i.site || 'YouTube').replace(/[<>&]/g, '')}</span>` : '';

  const box = $('#ytOpts');
  box.replaceChildren();
  i.options.forEach((o, n) => {
    const b = document.createElement('button');
    b.className = 'opt';
    b.setAttribute('role', 'radio');
    b.innerHTML = `<i class="dot"></i><span class="txt"><b></b><span></span></span><span class="sz"></span>`;
    b.querySelector('b').textContent = o.label;
    b.querySelector('.txt span').textContent = o.detail;
    b.querySelector('.sz').textContent = o.size ? '~' + mb(o.size) : '';
    b.addEventListener('click', () => pickOption(o));
    box.append(b);
  });
  pickOption(i.options[0]);
  resetYtState();
  show('#yt');
}

function pickOption(o) {
  ytOpt = o;
  [...$('#ytOpts').children].forEach((b, n) => {
    const on = ytInfo.options[n] === o;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  $('#ytNote').hidden = !o.note;
  $('#ytNote').textContent = o.note || '';
  $('#ytLabel').textContent = o.kind === 'audio' ? 'Download audio' : 'Download video';
}

function resetYtState() {
  ytJob = null;
  for (const s of ['#ytProg', '#ytDone', '#ytFix']) $(s).hidden = true;
  $('#ytDownload').hidden = false;
  $('#ytDownload').disabled = false;
  $('#ytOpts').style.pointerEvents = '';
}

async function startYouTube() {
  $('#ytDownload').disabled = true;
  const r = await send({ type: 'yt-start', url: ytUrl, option: ytOpt, info: ytInfo });
  if (!r?.ok) {
    $('#ytDownload').disabled = false;
    return showYtError(r?.error || 'Could not start the download.', r?.code);
  }
  ytJob = r.job;
  showJob(r.job);
}

function showYtError(text, code) {
  $('#ytProg').hidden = true;
  $('#ytDone').hidden = false;
  $('#ytDone').classList.add('err');
  $('#ytDoneText').textContent = text;
  $('#ytShow').hidden = true;
  $('#ytFix').hidden = code !== 'update';
  $('#ytDownload').hidden = false;
  $('#ytDownload').disabled = false;
  $('#ytLabel').textContent = 'Try again';
}

function showJob(job) {
  const running = ['starting', 'downloading', 'finishing'].includes(job.status);
  $('#ytOpts').style.pointerEvents = running ? 'none' : '';
  $('#ytProg').hidden = !running;
  $('#ytDownload').hidden = running;
  $('#ytFix').hidden = true;
  $('#ytDone').hidden = running;
  $('#ytDone').classList.remove('err');
  if (running) {
    const bar = $('#ytProg .bar');
    bar.classList.toggle('busy', job.status === 'starting' || job.status === 'finishing');
    $('#ytBar').style.width = (job.percent || 0) + '%';
    $('#ytStatus').textContent =
      job.status === 'starting' ? 'Starting…'
      : job.status === 'finishing' ? 'Finishing – combining video and sound…'
      : `${job.percent || 0}% · downloading`;
  } else if (job.status === 'done') {
    $('#ytDoneText').textContent = `Saved ✓ ${job.bytes ? '(' + mb(job.bytes) + ')' : ''} in Downloads/Grab/${(ytInfo?.site || 'YouTube').toLowerCase()}`;
    $('#ytShow').hidden = false;
    $('#ytDownload').hidden = false;
    $('#ytLabel').textContent = 'Download again';
  } else if (job.status === 'error') {
    showYtError(job.error || 'The download failed.', job.code);
  } else if (job.status === 'cancelled') {
    resetYtState();
  }
}

async function updateEngine() {
  const note = (t) => ($('#ytDoneText').textContent = t);
  const inYt = !$('#yt').hidden;
  if (inYt) { $('#ytDone').hidden = false; $('#ytFix').hidden = true; note('Updating the YouTube engine… this can take a minute.'); }
  else { $('#loading').textContent = 'Updating the YouTube engine… this can take a minute.'; show('#loading'); }
  const r = await send({ type: 'yt-update' });
  if (!r?.ok) return inYt ? showYtError('Update failed: ' + (r?.error || 'unknown error'), 'update') : none('Update failed', r?.error || 'Unknown error');
  if (inYt) { $('#ytDone').classList.remove('err'); note(`Updated to ${r.version}. Press the button to try again.`); $('#ytLabel').textContent = 'Try again'; }
  else openYouTube(ytUrl);
}

$('#ytDownload').addEventListener('click', startYouTube);
$('#ytCancel').addEventListener('click', () => ytJob && send({ type: 'yt-cancel', id: ytJob.id }));
$('#ytShow').addEventListener('click', () => ytJob?.path && send({ type: 'yt-reveal', path: ytJob.path }));
$('#ytUpdate').addEventListener('click', updateEngine);
$('#copyCmd').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(HELPER_CMD); $('#copyCmd').textContent = 'Copied ✓'; } catch {}
});
$('#recheck').addEventListener('click', () => openYouTube(ytUrl));
chrome.runtime.onMessage.addListener((m) => {
  if (m?.type === 'yt-job' && ytJob && m.job.id === ytJob.id) {
    ytJob = m.job;
    showJob(m.job);
  }
});
// @strip-end:youtube

async function start() {
  // @strip-start:youtube
  // the on-page YouTube button opens the popup for the video you pointed at
  try {
    const { ytPending } = await chrome.storage.session.get('ytPending');
    if (ytPending) {
      await chrome.storage.session.remove('ytPending');
      if (Date.now() - ytPending.at < 20000 && isYouTubeVideoUrl(ytPending.url)) {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await openYouTube(ytPending.url);
        return prefillFromClipboard();
      }
    }
  } catch {}
  // @strip-end:youtube
  // a link lookup that finished after the popup was closed
  try {
    const { linkResult } = await chrome.storage.session.get('linkResult');
    if (linkResult && Date.now() - linkResult.at < 120000) {
      await chrome.storage.session.remove('linkResult');
      items = linkResult.items;
      fromLink = true;
      $('#link').value = linkResult.url;
      return render();
    }
  } catch {}
  await load();
  await prefillFromClipboard(); // @strip-line:clipboard
}

function render() {
  const first = items[0];
  const video = first.type === 'video';
  const p = $('#preview');
  p.replaceChildren();
  if (first.poster || !video) {
    const img = new Image();
    img.src = video ? first.poster : first.url;
    img.onload = () => {
      if (!first.width) { first.width = img.naturalWidth; first.height = img.naturalHeight; chips(); }
    };
    p.append(img);
  } else {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata'; v.src = first.url + '#t=0.5';
    v.onloadedmetadata = () => {
      if (!first.width) { first.width = v.videoWidth; first.height = v.videoHeight; chips(); }
    };
    p.append(v);
  }
  if (items.length > 1) p.insertAdjacentHTML('beforeend', `<span class="count">1 of ${items.length}</span>`);

  const site = { instagram: 'Instagram', tiktok: 'TikTok' }[first.site] || first.site || '';
  $('#who').textContent = (first.author ? `@${first.author} · ${site}` : site) + (fromLink ? ' · from link' : '');

  const kind = video ? 'video' : 'photo';
  $('#dlLabel').textContent = items.length > 1
    ? `Download ${items.length} ${items.every((i) => i.type === 'video') ? 'videos' : items.every((i) => i.type === 'image') ? 'photos' : 'files'}`
    : `Download ${kind}`;
  chips();
  show('#found');
  probeSize(first);
}

function chips(bytes) {
  const first = items[0];
  if (bytes !== undefined) first.bytes = bytes;
  const out = [];
  if (first.hq) out.push(`<span class="chip hq">${first.site === 'tiktok' && first.type === 'video' ? 'No watermark' : 'Original quality'}</span>`);
  if (first.width && first.height) out.push(`<span class="chip">${first.width}x${first.height}</span>`);
  if (first.duration) out.push(`<span class="chip">${Math.floor(first.duration / 60)}:${String(Math.round(first.duration % 60)).padStart(2, '0')}</span>`);
  if (first.bytes) out.push(`<span class="chip">${first.bytes < 1048576 ? Math.round(first.bytes / 1024) + ' KB' : (first.bytes / 1048576).toFixed(1) + ' MB'}</span>`);
  $('#chips').innerHTML = out.join('');
}

async function probeSize(it) {
  if (it.url.startsWith('data:') || it.segments) return; // streamed: size known only once joined
  try {
    let r = await fetch(it.url, { method: 'HEAD', credentials: 'include' });
    let len = r.ok ? Number(r.headers.get('content-length')) : 0;
    if (!len) {
      const ac = new AbortController();
      r = await fetch(it.url, { headers: { Range: 'bytes=0-0' }, credentials: 'include', signal: ac.signal });
      const cr = r.headers.get('content-range');
      len = cr ? Number(cr.split('/')[1]) : 0;
      ac.abort();
    }
    if (len) chips(len);
  } catch {}
}

async function download() {
  const btn = $('#download');
  if (btn.disabled) return;
  btn.disabled = true;
  const label = $('#dlLabel').textContent;
  $('#dlLabel').textContent = 'Saving…';
  $('#done').hidden = true;
  const payload = items.map(({ key, type, url, alts, site, name, segments }) => ({ key, type, url, alts, site, name, segments }));
  const r = await chrome.runtime
    .sendMessage({ type: 'download', items: payload })
    .catch((e) => ({ ok: 0, failed: items.length, errors: [String(e?.message || e)], ids: [] }));
  lastIds = r.ids || [];
  const done = $('#done');
  done.hidden = false;
  done.classList.toggle('err', !!r.failed);
  $('#doneText').textContent = r.failed
    ? `Couldn't save${r.errors?.[0] ? ': ' + r.errors[0] : ''}`
    : `Saved to Downloads/Grab ✓`;
  $('#showFile').hidden = !lastIds.length;
  $('#dlLabel').textContent = r.failed ? 'Try again' : label;
  btn.disabled = false;
}

$('#download').addEventListener('click', download);
$('#showFile').addEventListener('click', () => lastIds[0] && chrome.downloads.show(lastIds[0]));

$('#all').addEventListener('click', async () => {
  if (!tab) return;
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch {
    await chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
  window.close();
});

// settings
$('#settingsBtn').addEventListener('click', () => ($('#settings').hidden = !$('#settings').hidden));
chrome.storage.sync.get({ overlay: true, overlayImages: true }).then((s) => {
  $('#overlay').checked = s.overlay;
  $('#overlayImages').checked = s.overlayImages; // @strip-line:allsites
});
chrome.storage.sync.remove('instant').catch(() => {}); // clear the old auto-download setting
$('#overlay').addEventListener('change', (e) => chrome.storage.sync.set({ overlay: e.target.checked }));
$('#overlayImages').addEventListener('change', (e) => chrome.storage.sync.set({ overlayImages: e.target.checked })); // @strip-line:allsites
chrome.commands.getAll().then((cmds) => {
  const c = cmds.find((x) => x.name === 'download-current');
  $('#shortcut').textContent = c?.shortcut || 'not set';
});
$('#shortcutLink').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

start();
