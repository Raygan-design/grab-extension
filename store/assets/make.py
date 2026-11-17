#!/usr/bin/env python3
"""Makes the Chrome Web Store images for Grab: screenshots (1280x800), small promo tile (440x280)
and marquee (1400x560).

    python3 store/build.py          # first: builds the store version these images show
    python3 store/assets/make.py    # then: renders the images into store/assets/png/

The scenes use the REAL store popup and side panel (from store/dist/grab-store) with stand-in data and
artwork generated here, so no one else's posts, faces or logos appear. Needs Google Chrome.
"""
import json
import math
import os
import random
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
STORE = os.path.dirname(HERE)
DIST = os.path.join(STORE, "dist", "grab-store")
WORK = os.path.join(HERE, "work")
PNG = os.path.join(HERE, "png")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

TEAL, TEAL_LIGHT = "#14b8a6", "#2dd4bf"


# ---------------------------------------------------------------- artwork
def ridge(w, h, base, amp, seed, freq=1.0, steps=48):
    rnd = random.Random(seed)
    ph = [rnd.uniform(0, 6.28) for _ in range(3)]
    pts = []
    for i in range(steps + 1):
        x = w * i / steps
        t = i / steps * 6.28 * freq
        y = base + amp * (0.55 * math.sin(t + ph[0]) + 0.3 * math.sin(2.3 * t + ph[1]) + 0.15 * math.sin(4.1 * t + ph[2]))
        pts.append("%.1f,%.1f" % (x, y))
    return "M0,%d L%s L%d,%d Z" % (h, " L".join(pts), w, h)


def svg(w, h, body, defs=""):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" preserveAspectRatio="xMidYMid slice">'
            "<defs>%s</defs>%s</svg>" % (w, h, w, h, defs, body))


def grad(id_, stops, x1=0, y1=0, x2=0, y2=1):
    s = "".join('<stop offset="%s" stop-color="%s"/>' % (o, c) for o, c in stops)
    return '<linearGradient id="%s" x1="%s" y1="%s" x2="%s" y2="%s">%s</linearGradient>' % (id_, x1, y1, x2, y2, s)


def art_sunset(w, h):
    d = grad("sky", [(0, "#ffb870"), (0.45, "#e0527a"), (1, "#3b2a72")])
    d += '<radialGradient id="glow"><stop offset="0" stop-color="#fff2c4" stop-opacity=".95"/><stop offset="1" stop-color="#fff2c4" stop-opacity="0"/></radialGradient>'
    cx, cy = w * 0.5, h * 0.52
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/><circle cx="%d" cy="%d" r="%d" fill="url(#glow)"/><circle cx="%d" cy="%d" r="%d" fill="#ffe9b0"/>' % (cx, cy, h * 0.42, cx, cy, h * 0.11)
    for i, (c, o) in enumerate([("#8a3f7e", 0.62), ("#5b2c6f", 0.72), ("#2c1a4d", 0.84)]):
        b += '<path d="%s" fill="%s"/>' % (ridge(w, h, h * o, h * 0.07, 10 + i, 1.4 + i * 0.5), c)
    return svg(w, h, b, d)


def art_ocean(w, h):
    d = grad("sky", [(0, "#8fd3f4"), (1, "#f2fbff")]) + grad("sea", [(0, "#2a7fb8"), (1, "#0a3558")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/><rect y="%d" width="100%%" height="%d" fill="url(#sea)"/>' % (h * 0.55, h * 0.45)
    b += '<circle cx="%d" cy="%d" r="%d" fill="#fffbe6"/>' % (w * 0.72, h * 0.28, h * 0.07)
    for i in range(7):
        y = h * (0.58 + i * 0.06)
        b += '<path d="%s" fill="#ffffff" fill-opacity="%.2f"/>' % (ridge(w, int(y + h * 0.05), y, h * 0.012, 40 + i, 6 + i), 0.10 + 0.02 * i)
    b += '<path d="M%d,%d L%d,%d L%d,%d Z" fill="#fff"/><path d="M%d,%d L%d,%d L%d,%d Z" fill="#ffd9a8"/>' % (
        w * .3, h * .53, w * .3, h * .38, w * .38, h * .53, w * .3, h * .53, w * .3, h * .43, w * .24, h * .53)
    return svg(w, h, b, d)


def art_forest(w, h):
    d = grad("sky", [(0, "#d9f0e2"), (1, "#8fcfae")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/>'
    b += '<path d="%s" fill="#6fb38f"/>' % ridge(w, h, h * 0.55, h * 0.06, 21, 1.3)
    rnd = random.Random(5)
    for row, (col, base, size) in enumerate([("#2f7a5a", 0.66, 0.2), ("#1f5c46", 0.8, 0.28), ("#134536", 0.97, 0.36)]):
        n = 9 + row * 3
        for i in range(n):
            x = w * (i + rnd.uniform(0.1, 0.9)) / n
            th = h * size * rnd.uniform(0.8, 1.15)
            tw = th * 0.42
            y = h * base
            b += '<path d="M%.0f,%.0f L%.0f,%.0f L%.0f,%.0f Z" fill="%s"/>' % (x - tw / 2, y, x, y - th, x + tw / 2, y, col)
    return svg(w, h, b, d)


def art_city(w, h):
    d = grad("sky", [(0, "#1d2b64"), (0.6, "#a5568c"), (1, "#f8cdda")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/>'
    rnd = random.Random(9)
    for layer, (col, top, win) in enumerate([("#2b2a55", 0.45, "#ffd98a"), ("#171a3a", 0.58, "#ffe9b0")]):
        x = -10
        while x < w:
            bw = rnd.randint(int(w * 0.05), int(w * 0.11))
            bh = h * rnd.uniform(top, top + 0.3) if layer else h * rnd.uniform(top, top + 0.22)
            y = h - bh
            b += '<rect x="%d" y="%d" width="%d" height="%d" fill="%s"/>' % (x, y, bw, bh, col)
            for wy in range(int(y + 18), int(h - 10), 26):
                for wx in range(x + 8, x + bw - 10, 20):
                    if rnd.random() < 0.38:
                        b += '<rect x="%d" y="%d" width="8" height="12" fill="%s" opacity=".85"/>' % (wx, wy, win)
            x += bw + rnd.randint(2, 8)
    return svg(w, h, b, d)


def art_dunes(w, h):
    d = grad("sky", [(0, "#ffd9a0"), (1, "#fbeed2")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/><circle cx="%d" cy="%d" r="%d" fill="#fff6dc"/>' % (w * 0.25, h * 0.25, h * 0.06)
    for i, c in enumerate(["#f0b977", "#dd9a56", "#c07a3c", "#98582a"]):
        b += '<path d="%s" fill="%s"/>' % (ridge(w, h, h * (0.5 + i * 0.13), h * 0.08, 70 + i, 0.9 + i * 0.2), c)
    return svg(w, h, b, d)


def art_aurora(w, h):
    d = grad("sky", [(0, "#050b1f"), (1, "#0b2a3a")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/>'
    rnd = random.Random(3)
    for _ in range(90):
        b += '<circle cx="%.0f" cy="%.0f" r="%.1f" fill="#fff" opacity="%.2f"/>' % (rnd.uniform(0, w), rnd.uniform(0, h * 0.7), rnd.uniform(0.6, 1.8), rnd.uniform(0.3, 0.95))
    for i, (c, o) in enumerate([("#2dd4bf", 0.32), ("#34d399", 0.42), ("#60a5fa", 0.52)]):
        b += '<path d="%s" fill="%s" fill-opacity=".32"/>' % (ridge(w, int(h * (o + 0.25)), h * o, h * 0.1, 90 + i, 1.1 + i * 0.4), c)
    b += '<path d="%s" fill="#04101a"/>' % ridge(w, h, h * 0.86, h * 0.04, 17, 1.6)
    return svg(w, h, b, d)


def art_peaks(w, h):
    d = grad("sky", [(0, "#6aa5ff"), (1, "#dcecff")])
    b = '<rect width="100%%" height="100%%" fill="url(#sky)"/>'
    for i, (c, o) in enumerate([("#9db4d6", 0.5), ("#6f87b0", 0.6), ("#3f5681", 0.72)]):
        b += '<path d="%s" fill="%s"/>' % (ridge(w, h, h * o, h * 0.17, 33 + i, 1.2 + i * 0.5), c)
    b += '<path d="%s" fill="#eaf1fb" opacity=".9"/>' % ridge(w, h, h * 0.9, h * 0.05, 52, 2)
    return svg(w, h, b, d)


def art_blobs(w, h):
    d = grad("bg", [(0, "#0f766e"), (1, "#312e81")], 0, 0, 1, 1)
    b = '<rect width="100%%" height="100%%" fill="url(#bg)"/>'
    rnd = random.Random(8)
    for c in ["#2dd4bf", "#f472b6", "#fbbf24", "#60a5fa"]:
        b += '<circle cx="%.0f" cy="%.0f" r="%.0f" fill="%s" opacity=".38"/>' % (rnd.uniform(0, w), rnd.uniform(0, h), rnd.uniform(h * 0.15, h * 0.35), c)
    return svg(w, h, b, d)


ARTS = {"sunset": art_sunset, "ocean": art_ocean, "forest": art_forest, "city": art_city,
        "dunes": art_dunes, "aurora": art_aurora, "peaks": art_peaks, "blobs": art_blobs}


def write_art():
    os.makedirs(os.path.join(WORK, "art"), exist_ok=True)
    for name, fn in ARTS.items():
        open(os.path.join(WORK, "art", name + "_l.svg"), "w").write(fn(1600, 900))
        open(os.path.join(WORK, "art", name + "_p.svg"), "w").write(fn(900, 1600))


# ---------------------------------------------------------------- shared look
CSS = """
*{box-sizing:border-box}
html,body{margin:0}
body{position:relative;overflow:hidden;background:#0c1114;color:#fff;
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.bg{position:absolute;inset:0;background:
  radial-gradient(900px 620px at 88% 8%,rgba(20,184,166,.30),transparent 62%),
  radial-gradient(720px 520px at 0% 105%,rgba(20,184,166,.16),transparent 60%),#0c1114}
.brand{position:absolute;left:72px;top:54px;display:flex;gap:12px;align-items:center;font-weight:700;font-size:20px;letter-spacing:-.2px}
.brand img{width:38px;height:38px;border-radius:10px}
.copy{position:absolute;left:72px;top:200px;width:452px}
.copy h1{font-size:58px;line-height:1.04;letter-spacing:-1.8px;margin:0 0 22px;font-weight:800}
.copy h1 em{font-style:normal;color:#2dd4bf}
.copy p{font-size:22px;line-height:1.45;color:#b4c3c6;margin:0}
.win{position:absolute;background:#1f2528;border-radius:14px;overflow:hidden;
  box-shadow:0 40px 90px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.10)}
.bar{height:40px;background:#2b3236;display:flex;align-items:center;gap:8px;padding:0 14px}
.dot{width:12px;height:12px;border-radius:50%}
.tab{margin-left:12px;height:28px;margin-top:12px;background:#242a2e;border-radius:9px 9px 0 0;color:#cfd8da;font-size:12px;
  display:flex;align-items:center;padding:0 14px;min-width:170px;align-self:flex-end}
.tools{height:44px;background:#242a2e;display:flex;align-items:center;gap:10px;padding:0 12px}
.addr{flex:1;height:30px;border-radius:15px;background:#161b1e;color:#9fb0b4;font-size:13px;display:flex;align-items:center;padding:0 14px;gap:8px}
.ext{width:30px;height:30px;border-radius:8px;display:grid;place-items:center}
.ext img{width:22px;height:22px;border-radius:6px}
.page{position:absolute;left:0;right:0;top:84px;bottom:0;background:#eef0f2;overflow:hidden}
.nav{height:50px;background:#fff;border-bottom:1px solid #e2e5e8;display:flex;align-items:center;padding:0 22px;gap:10px;font-weight:800;color:#111;font-size:18px;letter-spacing:-.3px}
.nav i{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,#f59e0b,#ec4899)}
.post{position:absolute;background:#fff;border-radius:16px;box-shadow:0 1px 3px rgba(0,0,0,.08);overflow:hidden}
.ph{display:flex;align-items:center;gap:10px;padding:12px 14px;color:#111;font-size:14px;font-weight:700}
.ph i{width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,#34d399,#3b82f6)}
.ph span{display:block;font-weight:400;color:#6b7280;font-size:12px}
.media{position:relative;display:block;width:100%;overflow:hidden;background:#000}
.media img{display:block;width:100%;height:100%;object-fit:cover}
.play{position:absolute;left:12px;bottom:12px;background:rgba(0,0,0,.65);color:#fff;border-radius:999px;padding:5px 10px 5px 8px;font-size:12px;font-weight:700;display:flex;gap:5px;align-items:center}
.bars{padding:12px 14px 16px}
.bars b{display:block;height:9px;border-radius:5px;background:#e5e7eb;margin-bottom:8px}
.pop{position:absolute;background:#1c1c1e;border-radius:12px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.10)}
.pop iframe{display:block;border:0;background:#1c1c1e}
.dl{position:absolute;display:flex;align-items:center;gap:6px;font:600 12px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;color:#fff;
  background:rgba(15,15,15,.82);border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:8px 12px 8px 10px;box-shadow:0 4px 14px rgba(0,0,0,.35)}
.dl.hot{background:#0d9488;border-color:#0d9488}
.dl svg{width:14px;height:14px}
.cursor{position:absolute;width:26px;height:26px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
.chip{display:inline-flex;gap:8px;align-items:center;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);border-radius:999px;padding:8px 14px;font-size:15px;color:#cfdcde}
"""

ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>'
CURSOR = '<svg class="cursor" viewBox="0 0 24 24"><path d="M4 2l15 9-6.5 1.6L9.2 19z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'


def page(body, w=1280, h=800, extra_css=""):
    return ('<!doctype html><html><head><meta charset="utf-8"><style>%s%s body{width:%dpx;height:%dpx}</style></head>'
            "<body>%s</body></html>" % (CSS, extra_css, w, h, body))


def browser(left, top, width, height, url, inner, tab="Moments – sunsets.daily"):
    return ('<div class="win" style="left:%dpx;top:%dpx;width:%dpx;height:%dpx">'
            '<div class="bar"><i class="dot" style="background:#ff5f57"></i><i class="dot" style="background:#febc2e"></i><i class="dot" style="background:#28c840"></i>'
            '<div class="tab">%s</div></div>'
            '<div class="tools"><div class="addr">🔒 %s</div><div class="ext"><img src="icons/32.png" alt=""></div></div>'
            '<div class="page">%s</div></div>' % (left, top, width, height, tab, url, inner))


def post(left, top, width, art, media_h, name="sunsets.daily", sub="2 hours ago", length=None, extra=""):
    play = '<span class="play">▶ %s</span>' % length if length else ""
    return ('<div class="post" style="left:%dpx;top:%dpx;width:%dpx"><div class="ph"><i></i><div>%s<span>%s</span></div></div>'
            '<div class="media" style="height:%dpx"><img src="art/%s" alt="">%s%s</div>'
            '<div class="bars"><b style="width:82%%"></b><b style="width:54%%;margin-bottom:0"></b></div></div>'
            % (left, top, width, name, sub, media_h, art, play, extra))


# ---------------------------------------------------------------- stand-in browser APIs for the real popup/panel
STUB = """<script>
const O='%ORIGIN%';
const ev={addListener(){}};
const MEDIA=%MEDIA%;
const FAKE_BYTES=%BYTES%;
window.chrome={
 tabs:{query:async()=>[{id:1,url:'https://moments.example/watch/84201'}],
   sendMessage:async(id,msg)=>msg.type==='scan'?{ok:true,site:'web',items:MEDIA,onScreen:%ONSCREEN%}:(%CURRENT%),
   create(){},onActivated:ev,onUpdated:ev},
 runtime:{sendMessage:async(m)=>{ if(m.type==='resolve-link') return {ok:true,items:MEDIA,site:'web'}; return {ok:1,failed:0,ids:[1]} },onMessage:ev},
 scripting:{executeScript:async()=>{}},storage:{sync:{get:async d=>d,set:async()=>{},remove:async()=>{}}},downloads:{show(){}},
 commands:{getAll:async()=>[{name:'download-current',shortcut:'\\u2325\\u21e7D'}]},sidePanel:{open:async()=>{}}};
const realFetch=window.fetch.bind(window);
window.fetch=async(u,o)=>{ const m=String(u).match(/[?&]i=(\\d+)/); if(m && o&&o.method==='HEAD'){ const b=FAKE_BYTES[+m[1]]||[0,'image/jpeg'];
  return new Response(null,{status:200,headers:{'content-length':String(b[0]),'content-type':b[1]}}); } return realFetch(u,o); };
try{ localStorage.setItem('grab.grid','%GRID%') }catch(e){}
%AFTER%
</script>"""


def demo_page(src_html, origin, media, onscreen="[]", current="({ok:true,items:[]})", grid="", bytes_="{}", after=""):
    s = open(os.path.join(DIST, src_html), encoding="utf-8").read()
    stub = (STUB.replace("%ORIGIN%", origin).replace("%MEDIA%", json.dumps(media)).replace("%ONSCREEN%", onscreen)
            .replace("%CURRENT%", current).replace("%GRID%", grid).replace("%BYTES%", bytes_).replace("%AFTER%", after))
    marker = '<script src="%s">' % ("popup.js" if "popup" in src_html else "panel.js")
    assert marker in s, src_html
    return s.replace(marker, stub + marker)


# ---------------------------------------------------------------- the scenes
def build_pages(origin):
    A = origin + "/art/"
    # one video, shown in the popup
    vid = [{"key": "m1", "type": "video", "url": origin + "/clip.mp4", "segments": ["x"], "site": "Moments", "author": "sunsets.daily",
            "hq": True, "width": 1080, "height": 1920, "bytes": 14 * 1048576 + 300000, "poster": A + "sunset_p.svg", "name": "sunsets"}]
    cur = "({ok:true,items:MEDIA})"
    open(os.path.join(WORK, "popup_video.html"), "w").write(demo_page("popup.html", origin, vid, current=cur))
    # paste-a-link: starts empty, then pastes and presses Get
    after = ("setTimeout(()=>{const i=document.querySelector('#link');i.value='https://\\u2026/reel/Cx4kP2';"
             "document.querySelector('#linkForm').dispatchEvent(new Event('submit',{cancelable:true}));},350);")
    open(os.path.join(WORK, "popup_link.html"), "w").write(demo_page("popup.html", origin, vid, after=after))

    # side panel: a page full of images and videos
    plan = [("forest_l", "video", 1920, 1080, 22100000, "video/mp4"), ("sunset_l", "image", 3000, 2000, 482000, "image/jpeg"),
            ("ocean_l", "image", 4096, 2730, 913000, "image/jpeg"), ("city_l", "image", 1920, 1280, 388000, "image/png"),
            ("aurora_p", "video", 1080, 1920, 15200000, "video/mp4"), ("dunes_l", "image", 2400, 1600, 276000, "image/webp"),
            ("peaks_l", "image", 3840, 2160, 1280000, "image/jpeg"), ("blobs_l", "image", 1600, 900, 94000, "image/png")]
    items, fb = [], {}
    for n, (art, kind, w, h, size, mime) in enumerate(plan):
        poster = A + art + ".svg?i=%d" % n
        items.append({"key": "p%d" % n, "type": kind, "url": (poster if kind == "image" else origin + "/v%d.mp4?i=%d" % (n, n)),
                      "poster": poster if kind == "video" else "", "site": "web", "width": w, "height": h, "name": "x"})
        fb[n] = [size, mime]
    open(os.path.join(WORK, "panel_demo.html"), "w").write(
        demo_page("panel.html", origin, items, onscreen=json.dumps([items[0]["url"]]), grid="1", bytes_=json.dumps(fb),
                  after="setTimeout(()=>{[...document.querySelectorAll('#list .card')].slice(0,3).forEach(c=>c.click())},900);"))
    return A


WIN_TOP, WIN_H = 40, 720          # browser window used by the scenes (page area is 636 px tall)


def scene_preview():
    pop = '<div class="pop" style="right:14px;top:6px;width:320px;height:600px"><iframe src="popup_video.html" width="320" height="600"></iframe></div>'
    inner = '<div class="nav"><i></i>Moments</div>' + post(28, 70, 268, "sunset_p.svg", 410, length="0:18")
    return page('<div class="bg"></div><div class="brand"><img src="icons/128.png" alt="">Grab Media Saver</div>'
                '<div class="copy"><h1>See it first.<br><em>Then save it.</em></h1><p>Click the icon to preview the video or photo you\u2019re looking at \u2013 with its size and quality \u2013 and save it in one click.</p></div>'
                + browser(572, WIN_TOP, 660, WIN_H, "moments.example/watch/84201", inner + pop))


def scene_button():
    btn = '<div class="dl hot" style="right:12px;top:12px">%s Download</div>' % ICON_DL
    inner = ('<div class="nav"><i></i>Moments</div>' +
             post(165, 68, 330, "ocean_p.svg", 440, name="harbor.light", sub="Just now", length="0:24", extra=btn) +
             '<div style="position:absolute;left:462px;top:156px">%s</div>' % CURSOR)
    return page('<div class="bg"></div><div class="brand"><img src="icons/128.png" alt="">Grab Media Saver</div>'
                '<div class="copy"><h1>One click,<br><em>right on the video.</em></h1><p>Point at a video or photo and press Download. You choose where it\u2019s saved \u2013 in its original quality.</p></div>'
                + browser(572, WIN_TOP, 660, WIN_H, "moments.example/harbor.light", inner))


def scene_link():
    def bubble(text, out=False, link=False):
        bg, col, align = ("#d1fae5", "#064e3b", "flex-end") if out else ("#ffffff", "#111827", "flex-start")
        body = '<span style="color:#2563eb;text-decoration:underline">%s</span>' % text if link else text
        return ('<div style="align-self:%s;background:%s;color:%s;border-radius:18px;padding:12px 15px;font-size:15px;line-height:1.35;'
                'max-width:240px;box-shadow:0 1px 2px rgba(0,0,0,.08)">%s</div>' % (align, bg, col, body))
    chat = ('<div style="position:absolute;left:24px;top:74px;width:270px;display:flex;flex-direction:column;gap:12px">'
            + bubble("Look at this one \U0001F60D") + bubble("https://\u2026/reel/Cx4kP2", link=True)
            + bubble("Saving it now \U0001F64C", out=True) + "</div>")
    pop = '<div class="pop" style="right:14px;top:6px;width:320px;height:600px"><iframe src="popup_link.html" width="320" height="600"></iframe></div>'
    inner = '<div class="nav"><i style="background:linear-gradient(135deg,#34d399,#3b82f6)"></i>Messages</div>' + chat + pop
    return page('<div class="bg"></div><div class="brand"><img src="icons/128.png" alt="">Grab Media Saver</div>'
                '<div class="copy"><h1>Paste a link.<br><em>Get the video.</em></h1><p>Copied a post\u2019s link in another app? Paste it into Grab and it finds the video or photo for you.</p></div>'
                + browser(572, WIN_TOP, 660, WIN_H, "messages.example", inner, tab="Messages"))


def scene_panel():
    panel = '<div class="pop" style="right:0;top:0;bottom:0;width:380px;border-radius:0"><iframe src="panel_demo.html" width="380" height="636"></iframe></div>'
    inner = ('<div class="nav"><i></i>Moments</div>' +
             post(24, 66, 190, "sunset_l.svg", 120, name="a.coast", sub="1h") + post(24, 252, 190, "forest_l.svg", 120, name="pine.walk", sub="3h") +
             post(226, 66, 120, "city_l.svg", 120, name="night.city", sub="5h"))
    return page('<div class="bg"></div><div class="brand"><img src="icons/128.png" alt="">Grab Media Saver</div>'
                '<div class="copy"><h1>Every image<br>and video, <em>listed.</em></h1><p>Open the side panel to see everything on a page with its format, dimensions and file size. Filter, pick, and download several at once.</p></div>'
                + browser(540, WIN_TOP, 700, WIN_H, "moments.example/collections/coast", inner + panel))


def scene_private():
    def card(icon, title, text):
        return ('<div style="flex:1;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);border-radius:22px;padding:34px 30px;min-height:290px">'
                '<div style="width:64px;height:64px;border-radius:18px;background:rgba(20,184,166,.18);display:grid;place-items:center;color:#2dd4bf;margin-bottom:26px">%s</div>'
                '<div style="font-size:27px;font-weight:700;letter-spacing:-.5px;margin-bottom:10px">%s</div>'
                '<div style="font-size:19px;line-height:1.5;color:#b4c3c6">%s</div></div>' % (icon, title, text))
    shield = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.6-3 8.3-7 10-4-1.7-7-5.4-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>'
    folder = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/><path d="M12 10v5m0 0l-2-2m2 2l2-2"/></svg>'
    laptop = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/></svg>'
    return page('<div class="bg"></div><div class="brand"><img src="icons/128.png" alt="">Grab Media Saver</div>'
                '<div style="position:absolute;left:72px;right:72px;top:170px"><div style="font-size:68px;font-weight:800;letter-spacing:-2px;line-height:1.04">Private by design.</div>'
                '<div style="font-size:26px;color:#b4c3c6;margin:18px 0 52px">No account. No analytics. No ads. No servers of ours.</div>'
                '<div style="display:flex;gap:24px">' +
                card(shield, "Nothing is collected", "Grab doesn’t track you or send anything about you anywhere.") +
                card(folder, "Straight to Downloads", "Files go from the site to your own Downloads folder – nothing in between.") +
                card(laptop, "Runs in your browser", "Everything happens on your computer, with permissions limited to the sites it supports.") +
                "</div></div>", 1280, 800)


def tile_small():
    cards = ('<img src="art/sunset_p.svg" style="position:absolute;right:92px;top:36px;width:112px;height:178px;object-fit:cover;border-radius:14px;transform:rotate(-7deg);box-shadow:0 14px 30px rgba(0,0,0,.5)" alt="">'
             '<img src="art/aurora_p.svg" style="position:absolute;right:26px;top:52px;width:112px;height:178px;object-fit:cover;border-radius:14px;transform:rotate(6deg);box-shadow:0 14px 30px rgba(0,0,0,.5)" alt="">')
    badge = '<div class="dl hot" style="right:18px;bottom:30px;font-size:13px;padding:10px 14px 10px 12px">%s Saved</div>' % ICON_DL
    return page('<div class="bg" style="background:radial-gradient(420px 300px at 90% 0%,rgba(20,184,166,.45),transparent 62%),#0c1114"></div>'
                '<img src="icons/128.png" style="position:absolute;left:30px;top:34px;width:64px;height:64px;border-radius:16px" alt="">'
                '<div style="position:absolute;left:30px;top:118px;font-size:34px;font-weight:800;letter-spacing:-1px;line-height:1.05;width:240px">Grab<br>Media Saver</div>'
                '<div style="position:absolute;left:30px;top:222px;font-size:16px;color:#b4c3c6;width:230px">Preview. Click. Saved.</div>' + cards + badge,
                440, 280)


def marquee():
    pop = '<div class="pop" style="left:770px;top:22px;width:320px;height:600px;transform:scale(.88);transform-origin:top left"><iframe src="popup_video.html" width="320" height="600"></iframe></div>'
    cards = ('<img src="art/ocean_p.svg" style="position:absolute;left:1120px;top:60px;width:150px;height:240px;object-fit:cover;border-radius:18px;transform:rotate(7deg);box-shadow:0 20px 40px rgba(0,0,0,.5)" alt="">'
             '<img src="art/city_p.svg" style="position:absolute;left:1216px;top:250px;width:140px;height:224px;object-fit:cover;border-radius:18px;transform:rotate(-5deg);box-shadow:0 20px 40px rgba(0,0,0,.5)" alt="">')
    return page('<div class="bg"></div>'
                '<div style="position:absolute;left:84px;top:96px;display:flex;gap:16px;align-items:center;font-size:26px;font-weight:700"><img src="icons/128.png" style="width:56px;height:56px;border-radius:14px" alt="">Grab Media Saver</div>'
                '<div style="position:absolute;left:84px;top:196px;font-size:70px;line-height:1.02;font-weight:800;letter-spacing:-2.2px;width:700px">See it first.<br><span style="color:#2dd4bf">Then save it.</span></div>'
                '<div style="position:absolute;left:84px;top:422px;font-size:24px;color:#b4c3c6;width:640px;line-height:1.4">Preview any video or photo, then save it in its original quality. No account, no tracking.</div>'
                + pop + cards, 1400, 560)


SHOTS = [
    ("01-preview-then-save.png", scene_preview, 1280, 800),
    ("02-one-click-on-the-video.png", scene_button, 1280, 800),
    ("03-paste-a-link.png", scene_link, 1280, 800),
    ("04-everything-on-the-page.png", scene_panel, 1280, 800),
    ("05-private-by-design.png", scene_private, 1280, 800),
    ("promo-tile-small-440x280.png", tile_small, 440, 280),
    ("promo-marquee-1400x560.png", marquee, 1400, 560),
]


# ---------------------------------------------------------------- run
def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def png_size(path):
    d = open(path, "rb").read(24)
    return struct.unpack(">II", d[16:24])


def main():
    if not os.path.isdir(DIST):
        sys.exit("Run  python3 store/build.py  first (the images show the store version).")
    if not os.path.exists(CHROME):
        sys.exit("Google Chrome not found at " + CHROME)
    os.makedirs(WORK, exist_ok=True)
    os.makedirs(PNG, exist_ok=True)
    for name in ("popup.css", "popup.js", "panel.css", "panel.js", "panel.html"):
        shutil.copy(os.path.join(DIST, name), os.path.join(WORK, name))
    os.makedirs(os.path.join(WORK, "icons"), exist_ok=True)
    for f in os.listdir(os.path.join(DIST, "icons")):
        shutil.copy(os.path.join(DIST, "icons", f), os.path.join(WORK, "icons", f))
    shutil.copy(os.path.join(DIST, "popup.html"), os.path.join(WORK, "popup.html"))
    write_art()

    port = free_port()
    origin = "http://127.0.0.1:%d" % port
    build_pages(origin)
    for fname, fn, w, h in SHOTS:
        open(os.path.join(WORK, fname.replace(".png", ".html")), "w", encoding="utf-8").write(fn())

    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1"], cwd=WORK,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)
    profile = tempfile.mkdtemp(prefix="grab-shots-")
    try:
        for fname, fn, w, h in SHOTS:
            out = os.path.join(PNG, fname)
            cmd = [CHROME, "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "--force-device-scale-factor=1",
                   "--user-data-dir=" + profile, "--window-size=%d,%d" % (w, h), "--virtual-time-budget=9000",
                   "--screenshot=" + out, "%s/%s" % (origin, fname.replace(".png", ".html"))]
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
            size = png_size(out)
            status = "ok" if size == (w, h) else "WRONG SIZE %s" % (size,)
            print("%-34s %4dx%-4d %s" % (fname, w, h, status))
            if size != (w, h):
                sys.exit(1)
    finally:
        server.terminate()
    print("\nImages are in", PNG)


if __name__ == "__main__":
    main()
