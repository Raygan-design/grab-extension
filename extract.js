// Shared by the page hook (MAIN world) and the content script.
// Walks Instagram / TikTok JSON and pulls out the original media URLs:
//  - Instagram: largest video_versions / image_versions2 entry (carousels split per slide)
//  - TikTok: video.playAddr (the clean stream without the watermark; downloadAddr has it), photo posts
(() => {
  if (globalThis.GrabExtract) return;

  const area = (o) => (Number(o?.width) || 0) * (Number(o?.height) || 0);
  const largest = (list) =>
    list.filter((c) => c && c.url).reduce((a, b) => (a && area(a) >= area(b) ? a : b), null);

  const clean = (s) => String(s || '').replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').slice(0, 60);
  const fileName = (site, author, code, index) =>
    [author || site, code].filter(Boolean).map(clean).join('_') + (index ? `_${index}` : '');

  function firstUrl(x) {
    if (!x) return '';
    if (typeof x === 'string') return x;
    const list = x.urlList || x.url_list || x.UrlList;
    return Array.isArray(list) ? list[0] || '' : '';
  }

  // ---------- Instagram ----------
  const isIg = (o) =>
    (Array.isArray(o.video_versions) && o.video_versions.length) ||
    o.image_versions2?.candidates ||
    (Array.isArray(o.carousel_media) && o.carousel_media.length) ||
    (o.display_url && (o.shortcode || o.dimensions));

  function igMedia(o, ctx, out) {
    const code = o.code || o.shortcode || ctx.code || '';
    const id = String(o.pk || o.id || o.shortcode || o.code || '');
    const author = o.user?.username || o.owner?.username || ctx.author || '';

    const kids = Array.isArray(o.carousel_media)
      ? o.carousel_media
      : (o.edge_sidecar_to_children?.edges || []).map((e) => e?.node).filter(Boolean);
    if (kids.length) {
      kids.forEach((k, i) => igMedia(k, { code, author, index: i + 1 }, out));
      return;
    }

    let img = null;
    const variants = [
      ...(o.image_versions2?.candidates || []).map((c) => c.url),
      ...(o.display_resources || []).map((r) => r.src),
      o.display_url,
    ].filter(Boolean);
    const cands = o.image_versions2?.candidates;
    if (Array.isArray(cands) && cands.length) img = largest(cands);
    else if (Array.isArray(o.display_resources) && o.display_resources.length)
      img = largest(o.display_resources.map((r) => ({ url: r.src, width: r.config_width, height: r.config_height })));
    else if (o.display_url) img = { url: o.display_url, width: o.dimensions?.width, height: o.dimensions?.height };

    let vid = null;
    if (Array.isArray(o.video_versions) && o.video_versions.length) vid = largest(o.video_versions);
    else if (o.video_url) vid = { url: o.video_url, width: o.dimensions?.width, height: o.dimensions?.height };

    const base = {
      site: 'instagram', postCode: code, author, hq: true, variants,
      name: fileName('instagram', author, code || id, ctx.index),
    };
    if (vid?.url) {
      const dash = String(o.video_dash_manifest || '').match(/mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?([\d.]+)S"/);
      const duration = Number(o.video_duration) || (dash ? (+dash[1] || 0) * 3600 + (+dash[2] || 0) * 60 + +dash[3] : 0);
      out.push({ ...base, key: `ig:${id}:v`, type: 'video', url: vid.url, width: vid.width, height: vid.height, poster: img?.url || '', duration });
    } else if (img?.url) {
      out.push({ ...base, key: `ig:${id}:i`, type: 'image', url: img.url, width: img.width, height: img.height });
    }
  }

  // ---------- TikTok ----------
  const isTt = (o) =>
    o.id && (
      (Array.isArray(o.imagePost?.images) && o.imagePost.images.length) ||
      (o.video && typeof o.video === 'object' && (o.video.playAddr || o.video.PlayAddrStruct || o.video.bitrateInfo))
    );

  function ttItem(o, out) {
    const id = String(o.id);
    const author = typeof o.author === 'string' ? o.author : o.author?.uniqueId || o.author?.unique_id || '';
    const base = { site: 'tiktok', postCode: id, author, hq: true };

    const images = o.imagePost?.images;
    if (Array.isArray(images) && images.length) {
      images.forEach((im, i) => {
        const url = firstUrl(im.imageURL) || firstUrl(im.displayImage);
        if (url) out.push({
          ...base, key: `tt:${id}:i${i}`, type: 'image', url,
          width: im.imageWidth, height: im.imageHeight, name: fileName('tiktok', author, id, i + 1),
        });
      });
      return;
    }

    const v = o.video || {};
    const alts = (Array.isArray(v.bitrateInfo) ? v.bitrateInfo : [])
      .slice()
      .sort((a, b) => (b.Bitrate || 0) - (a.Bitrate || 0))
      .map((b) => firstUrl(b.PlayAddr))
      .filter(Boolean);
    const url = firstUrl(v.playAddr) || firstUrl(v.PlayAddrStruct) || alts[0];
    if (!url) return;
    out.push({
      ...base, key: `tt:${id}:v`, type: 'video', url,
      alts: alts.filter((a) => a !== url).slice(0, 3),
      width: v.width, height: v.height, duration: Number(v.duration) || 0,
      poster: firstUrl(v.originCover) || firstUrl(v.cover),
      name: fileName('tiktok', author, id),
    });
  }

  // ---------- X (Twitter) ----------
  // media entities: video_info.variants holds the real MP4 files at several bitrates
  const isX = (o) => typeof o.media_url_https === 'string' && (o.video_info?.variants || o.type === 'photo');

  function xMedia(o, out) {
    const m = String(o.expanded_url || '').match(/(?:x|twitter)\.com\/([^/]+)\/status\/(\d+)/);
    const author = m ? m[1] : '';
    const status = m ? m[2] : String(o.id_str || '');
    const idx = Number((String(o.expanded_url || '').match(/\/(?:photo|video)\/(\d+)/) || [])[1]) || 0;
    const base = { site: 'x', postCode: status, author, hq: true, name: fileName('x', author, status, idx) };
    const w = o.original_info?.width, h = o.original_info?.height;
    if (o.video_info?.variants) {
      const mp4 = o.video_info.variants
        .filter((v) => v.content_type === 'video/mp4' && v.url)
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      if (!mp4.length) return;
      out.push({
        ...base, key: `x:${o.id_str || o.media_key}:v`, type: 'video', url: mp4[0].url,
        alts: mp4.slice(1, 3).map((v) => v.url), width: w, height: h, poster: o.media_url_https,
        duration: (Number(o.video_info.duration_millis) || 0) / 1000,
      });
    } else {
      out.push({ ...base, key: `x:${o.id_str || o.media_key}:i`, type: 'image', url: xOrig(o.media_url_https), width: w, height: h });
    }
  }

  // pbs.twimg.com images: ask for the original upload instead of the resized copy
  function xOrig(url) {
    try {
      const u = new URL(url);
      if (!/twimg\.com$/.test(u.hostname) || !u.pathname.startsWith('/media/')) return url;
      const ext = (u.pathname.match(/\.(jpe?g|png|webp)$/i) || [])[1] || u.searchParams.get('format') || 'jpg';
      u.pathname = u.pathname.replace(/\.(jpe?g|png|webp)$/i, '');
      u.search = `?format=${ext.replace('jpeg', 'jpg')}&name=orig`;
      return u.href;
    } catch {
      return url;
    }
  }

  // ---------- LinkedIn ----------
  const isLi = (o) => Array.isArray(o.progressiveStreams) && o.progressiveStreams.length;

  function liMedia(o, out) {
    const streams = o.progressiveStreams
      .map((s) => ({ url: s.streamingLocations?.[0]?.url, bitrate: s.bitRate || 0, width: s.width, height: s.height }))
      .filter((s) => s.url)
      .sort((a, b) => b.bitrate - a.bitrate);
    if (!streams.length) return;
    const id = String(o.trackingId || o.entityUrn || o['*media'] || streams[0].url.split('?')[0].split('/').slice(-2).join('_'));
    const poster = o.thumbnail?.artifacts?.slice(-1)[0]?.fileIdentifyingUrlPathSegment
      ? (o.thumbnail.rootUrl || '') + o.thumbnail.artifacts.slice(-1)[0].fileIdentifyingUrlPathSegment : '';
    out.push({
      site: 'linkedin', key: `li:${id}:v`, type: 'video', url: streams[0].url, alts: streams.slice(1, 3).map((s) => s.url),
      width: streams[0].width, height: streams[0].height, poster, hq: true, postCode: id,
      duration: (Number(o.duration) || 0) / 1000, name: fileName('linkedin', '', id.replace(/\W+/g, '').slice(-16)),
    });
  }

  // ---------- walking ----------
  function walk(root) {
    const out = [];
    const seen = new WeakSet();
    const visit = (o, depth) => {
      // X tucks ad/card media inside JSON that is stored as a string (unified_card)
      if (typeof o === 'string') {
        if (o.length > 80 && o[0] === '{' && o.includes('media_url_https')) {
          try { visit(JSON.parse(o), depth + 1); } catch {}
        }
        return;
      }
      if (!o || typeof o !== 'object' || depth > 80 || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o)) {
        for (const x of o) visit(x, depth + 1);
        return;
      }
      try {
        if (isTt(o)) return ttItem(o, out);
        if (isIg(o)) return igMedia(o, {}, out);
        if (isX(o)) return xMedia(o, out);
        if (isLi(o)) return liMedia(o, out);
      } catch {}
      for (const k in o) visit(o[k], depth + 1);
    };
    visit(root, 0);
    const byKey = new Map();
    for (const i of out) if (!byKey.has(i.key)) byKey.set(i.key, i);
    return [...byKey.values()];
  }

  const MARKERS = /video_versions|image_versions2|display_url|playAddr|imagePost|media_url_https|progressiveStreams/;

  function fromText(text) {
    if (!text || !MARKERS.test(text)) return [];
    let t = text.trim();
    if (t.startsWith('for (;;);')) t = t.slice(9);
    if (t[0] !== '{' && t[0] !== '[') return [];
    try {
      return walk(JSON.parse(t));
    } catch {}
    // some Instagram responses are several JSON objects, one per line
    const out = [];
    for (const line of t.split(/\r?\n/)) {
      const l = line.trim();
      if (l[0] === '{') try { out.push(...walk(JSON.parse(l))); } catch {}
    }
    return out;
  }

  // LinkedIn streams video as a DASH manifest whose pieces each hold picture + sound.
  // Joining the init piece and every segment of the best quality gives one complete MP4.
  function fromLinkedInMpd(text, mpdUrl) {
    if (!/<MPD/.test(text || '')) return [];
    // Read the manifest with plain text matching (LinkedIn's page breaks the XML parser).
    const attr = (tag, name) => ((tag.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1] || '').replace(/&amp;/g, '&');
    const abs = (u) => { try { return new URL(u, mpdUrl).href; } catch { return ''; } };
    const reps = (text.match(/<Representation\b[\s\S]*?<\/Representation>/g) || [])
      .map((block) => {
        const open = block.match(/<Representation\b[^>]*>/)[0];
        const codecs = attr(open, 'codecs');
        const init = (block.match(/<Initialization\b[^>]*>/) || [''])[0];
        return {
          bandwidth: +attr(open, 'bandwidth') || 0, width: +attr(open, 'width') || 0, height: +attr(open, 'height') || 0, codecs,
          segments: [attr(init, 'sourceURL'), ...(block.match(/<SegmentURL\b[^>]*>/g) || []).map((t) => attr(t, 'media'))].filter(Boolean).map(abs),
        };
      })
      .filter((r) => r.segments.length > 1 && !/^(mp4a|opus|ac-3|ec-3)/.test(r.codecs))
      .sort((a, b) => b.bandwidth - a.bandwidth || b.width * b.height - a.width * a.height);
    const best = reps[0];
    if (!best) return [];
    const mpdTag = (text.match(/<MPD\b[^>]*>/) || [''])[0];
    const d = attr(mpdTag, 'mediaPresentationDuration').match(/PT(?:(\d+)H)?(?:(\d+)M)?([\d.]+)S/);
    const id = attr(mpdTag, 'id') || best.segments[0].split('?')[0].split('/').slice(-3).join('_');
    return [{
      site: 'linkedin', key: `li:${id}:v`, type: 'video', url: best.segments[0], segments: best.segments, hq: true, postCode: id,
      width: best.width, height: best.height, noAudio: !/mp4a|opus|ac-3|ec-3/.test(best.codecs),
      duration: d ? (+d[1] || 0) * 3600 + (+d[2] || 0) * 60 + +d[3] : 0, name: fileName('linkedin', '', id),
    }];
  }

  globalThis.GrabExtract = { walk, fromText, fileName, xOrig, fromLinkedInMpd };
})();
