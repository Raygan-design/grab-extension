// Fetches a media file (with cookies; Referer is added by the header rule)
// and hands back a blob: URL the background can pass to chrome.downloads.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  if (msg.type === 'fetch') {
    (msg.segments?.length ? fetchSegments(msg.segments) : fetchFirst(msg.urls || []))
      .then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg.type === 'revoke') {
    // give Chrome a moment to finish reading the blob
    setTimeout(() => {
      try { URL.revokeObjectURL(msg.blobUrl); } catch {}
    }, 30000);
  }
});

// Streamed videos (LinkedIn): download every piece in order and join them into one MP4.
async function fetchSegments(urls) {
  const parts = new Array(urls.length);
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++;
      const res = await fetch(urls[i], { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status} on piece ${i + 1} of ${urls.length}`);
      parts[i] = await res.blob();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const blob = new Blob(parts, { type: 'video/mp4' });
  return { ok: true, blobUrl: URL.createObjectURL(blob), mime: 'video/mp4', size: blob.size };
}

async function fetchFirst(urls) {
  let lastError = new Error('No URL to download');
  for (const url of urls) {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob.size) throw new Error('Empty file');
      return { ok: true, blobUrl: URL.createObjectURL(blob), mime: blob.type.split(';')[0], size: blob.size };
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}
