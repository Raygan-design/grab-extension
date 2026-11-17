// Shared by the background worker and the popup: is this a link to a single YouTube video?
globalThis.isYouTubeVideoUrl = (url) => {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return u.pathname.length > 1;
    if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return false;
    if (u.pathname === '/watch') return u.searchParams.has('v');
    return /^\/(shorts|live|embed|v)\/[\w-]{6,}/.test(u.pathname);
  } catch {
    return false;
  }
};
