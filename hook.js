// Runs inside Instagram / TikTok pages (MAIN world) from the very start.
// Watches the site's own API responses and passes the media it finds to content.js.
(() => {
  if (window.__grabHooked) return;
  window.__grabHooked = true;

  const found = new Map();
  const INTERESTING = /graphql|\/api\/|\/voyager\//;

  const publish = (items) => {
    const fresh = items.filter((i) => i && i.key && !found.has(i.key));
    fresh.forEach((i) => found.set(i.key, i));
    if (fresh.length) window.postMessage({ __grab: 'media', items: fresh }, '*');
  };
  const MPD = /dms\.licdn\.com\/playlist\/vid\/dash\//;
  const handle = (text, url = '') => {
    try {
      publish(MPD.test(url) ? GrabExtract.fromLinkedInMpd(text, url) : GrabExtract.fromText(text));
    } catch {}
  };
  const wanted = (url) => INTERESTING.test(url) || MPD.test(url);

  // fetch
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || String(args[0] || '');
      if (wanted(url)) res.clone().text().then((t) => handle(t, new URL(url, location.href).href), () => {});
    } catch {}
    return res;
  };

  // XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__grabUrl = String(url || '');
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (wanted(this.__grabUrl || '')) {
      this.addEventListener('load', () => {
        try {
          const url = new URL(this.__grabUrl, location.href).href;
          if (this.responseType === '' || this.responseType === 'text') handle(this.responseText, url);
          else if (this.responseType === 'json' && this.response) publish(GrabExtract.walk(this.response));
        } catch {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // content.js asks for everything found so far when it starts
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data?.__grab === 'hello') {
      window.postMessage({ __grab: 'media', items: [...found.values()] }, '*');
    }
  });
})();
