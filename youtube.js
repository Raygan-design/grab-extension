// Grab – YouTube support. YouTube hides its files behind scrambled links, so the download
// itself is done by the Grab helper app on your Mac (yt-dlp + ffmpeg) through Chrome's
// "native messaging". This file keeps that connection open (so downloads carry on after you
// close the popup), tracks each download, and answers the popup.

const HELPER = 'com.grab.media_helper';
const ACTIVE = new Set(['starting', 'downloading', 'finishing']);

let hostPort = null;
let seq = 0;
const pending = new Map(); // request id -> { resolve, reject }
const jobs = new Map();    // job id -> job

class HostError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function connectHost() {
  if (hostPort) return hostPort;
  const p = chrome.runtime.connectNative(HELPER);
  p.onMessage.addListener(onHostMessage);
  p.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message || 'The Grab helper closed unexpectedly.';
    if (hostPort === p) hostPort = null;
    const setup = /not found|forbidden|Specified native/i.test(reason);
    const err = new HostError(setup ? 'The Grab helper is not set up yet.' : reason, setup ? 'setup' : 'helper');
    for (const w of pending.values()) w.reject(err);
    pending.clear();
    for (const j of jobs.values()) {
      if (ACTIVE.has(j.status)) {
        j.status = 'error';
        j.error = err.message;
        j.code = err.code;
        publish(j);
      }
    }
  });
  hostPort = p;
  return p;
}

function request(payload, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const id = 'r' + ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new HostError('The helper took too long to answer. Try again.', 'timeout'));
    }, timeout);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    try {
      connectHost().postMessage({ id, ...payload });
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new HostError(String(e?.message || e), 'helper'));
    }
  });
}

function publish(job) {
  chrome.runtime.sendMessage({ type: 'yt-job', job }).catch(() => {});
}

function onHostMessage(m) {
  const job = jobs.get(m.id);
  if (job) {
    if (m.type === 'progress') {
      job.status = m.stage === 'finishing' ? 'finishing' : m.stage === 'starting' ? 'starting' : 'downloading';
      job.percent = m.percent;
    } else if (m.type === 'done') {
      job.status = 'done';
      job.percent = 100;
      job.path = m.path;
      job.bytes = m.size;
      notify(job);
    } else if (m.type === 'error') {
      job.status = 'error';
      job.error = m.message;
      job.code = m.code;
      notify(job);
    } else if (m.type === 'cancelled') {
      job.status = 'cancelled';
    }
    publish(job);
    return;
  }
  const w = pending.get(m.id);
  if (!w) return;
  pending.delete(m.id);
  if (m.type === 'error') w.reject(new HostError(m.message, m.code));
  else w.resolve(m);
}

function notify(job) {
  const ok = job.status === 'done';
  chrome.notifications.create('grab-' + job.id, {
    type: 'basic',
    iconUrl: 'icons/128.png',
    title: ok ? 'Saved from YouTube' : "Couldn't save from YouTube",
    message: ok ? `${job.title}\nClick to show in Finder` : job.error || 'Something went wrong.',
  });
}

chrome.notifications.onClicked.addListener((id) => {
  const job = jobs.get(String(id).replace(/^grab-/, ''));
  if (job?.path) request({ type: 'reveal', path: job.path }).catch(() => {});
  chrome.notifications.clear(id);
});

function startJob({ url, option, info }) {
  const same = [...jobs.values()].find(
    (j) => ACTIVE.has(j.status) && j.videoId === info.videoId && j.optionId === option.id
  );
  if (same) return same;
  const id = 'j' + ++seq;
  const job = {
    id, status: 'starting', percent: 0, url,
    title: info.title, thumbnail: info.thumbnail, videoId: info.videoId,
    optionId: option.id, label: `${option.label} · ${option.detail}`, kind: option.kind,
  };
  jobs.set(id, job);
  while (jobs.size > 20) jobs.delete(jobs.keys().next().value); // keep the last 20
  try {
    connectHost().postMessage({
      id, type: 'download', url, format: option.format, kind: option.kind,
      videoId: info.videoId, totalBytes: option.size, parts: option.parts,
    });
  } catch (e) {
    job.status = 'error';
    job.error = String(e?.message || e);
  }
  publish(job);
  return job;
}

// the keyboard shortcut on a YouTube tab: save the best-for-editing version straight away
async function ytQuickDownload(tab, url = tab.url) {
  const tell = (text) => chrome.tabs.sendMessage(tab.id, { type: 'toast', text }).catch(() => {});
  try {
    tell('Grab: reading the YouTube video…');
    const { info } = await request({ type: 'info', url });
    const option = info.options[0];
    startJob({ url, option, info });
    tell(`Grab: downloading ${option.detail} – you'll get a notification when it's saved.`);
  } catch (e) {
    tell(e.code === 'setup' ? 'Grab: YouTube needs a one-time setup. Click the Grab icon.' : 'Grab: ' + e.message);
  }
}

async function handleYt(msg, sender) {
  switch (msg.type) {
    case 'yt-open': {
      // from the on-page button: open the popup showing THIS video (the popup reads this note)
      await chrome.storage.session.set({ ytPending: { url: msg.url, at: Date.now() } });
      try {
        await chrome.action.openPopup();
      } catch {
        // popup couldn't be opened from here: save the best-for-editing version straight away
        if (sender?.tab?.id) ytQuickDownload({ id: sender.tab.id }, msg.url);
      }
      return { ok: true };
    }
    case 'yt-status': {
      const r = await request({ type: 'ping' }, 20000);
      return { ok: true, helper: r.helper, ytdlp: r.ytdlp, ffmpeg: r.ffmpeg };
    }
    case 'yt-info': {
      const r = await request({ type: 'info', url: msg.url }, 90000);
      return { ok: true, info: r.info };
    }
    case 'yt-start':
      return { ok: true, job: startJob(msg) };
    case 'yt-jobs':
      return { ok: true, jobs: [...jobs.values()] };
    case 'yt-cancel':
      hostPort?.postMessage({ id: 'c' + ++seq, type: 'cancel', target: msg.id });
      return { ok: true };
    case 'yt-reveal':
      await request({ type: 'reveal', path: msg.path }, 20000);
      return { ok: true };
    case 'yt-update': {
      const r = await request({ type: 'update' }, 10 * 60 * 1000);
      return { ok: true, version: r.ytdlp };
    }
    default:
      return { ok: false, error: 'Unknown request' };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('yt-') || msg.type === 'yt-job') return;
  handleYt(msg, _sender).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e), code: e?.code }));
  return true;
});
