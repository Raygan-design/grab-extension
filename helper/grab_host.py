#!/usr/bin/python3
"""Grab helper – a Chrome "native messaging" host that saves YouTube videos with yt-dlp + ffmpeg.

Chrome starts this script when Grab needs it and talks to it over stdin/stdout
(4-byte length + JSON). Everything runs on your Mac; nothing is sent anywhere except
to YouTube itself. Works with the Python 3.8 that ships with macOS.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
from urllib.parse import urlparse

VERSION = "1.1.0"
HOME = os.path.expanduser("~")
OUT_BASE = os.environ.get("GRAB_OUT_DIR") or os.path.join(HOME, "Downloads", "Grab")  # one sub-folder per site
TOOL_DIRS = [os.path.join(HOME, ".grab", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
SITES = {  # links the helper may read -> folder name / label
    "youtube": (re.compile(r"(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$"), "YouTube"),
    "tiktok": (re.compile(r"(^|\.)tiktok\.com$"), "TikTok"),
}

_out_lock = threading.Lock()
_procs = {}  # job id -> subprocess
_procs_lock = threading.Lock()
_cancelled = set()


# ---------- Chrome native messaging I/O ----------

def send(obj):
    data = json.dumps(obj).encode("utf-8")
    with _out_lock:
        sys.stdout.buffer.write(struct.pack("=I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def read():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (n,) = struct.unpack("=I", raw)
    return json.loads(sys.stdin.buffer.read(n).decode("utf-8"))


# ---------- helpers ----------

class HelperError(Exception):
    def __init__(self, message, code=None):
        Exception.__init__(self, message)
        self.code = code


def find(tool):
    for d in TOOL_DIRS:
        p = os.path.join(d, tool)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return shutil.which(tool)


def tool_env():
    env = dict(os.environ)
    env["PATH"] = ":".join(TOOL_DIRS + [env.get("PATH", "")])
    env.setdefault("LANG", "en_US.UTF-8")
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def check_url(url):
    try:
        u = urlparse(url)
    except Exception:
        raise HelperError("That isn't a valid link.")
    if u.scheme not in ("http", "https") or not site_of(url):
        raise HelperError("That isn't a YouTube or TikTok link.")
    return url


def site_of(url):
    try:
        host = urlparse(url).hostname or ""
    except Exception:
        return None
    for name, (rx, _label) in SITES.items():
        if rx.search(host):
            return name
    return None


def friendly_error(stderr):
    lines = [l for l in (stderr or "").splitlines() if l.strip()]
    err = next((l for l in reversed(lines) if l.startswith("ERROR")), lines[-1] if lines else "Unknown error")
    msg = re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?", "", err).strip()
    low = msg.lower()
    code = None
    if "sign in to confirm" in low or "not a bot" in low:
        msg, code = "YouTube is asking this Mac to prove it's not a bot. Wait a few minutes and try again.", "bot"
    elif "private video" in low or "members-only" in low or "members only" in low:
        msg, code = "This video is private or members-only, so it can't be saved.", "private"
    elif "confirm your age" in low or "age-restricted" in low or "age restricted" in low:
        msg, code = "This video is age-restricted and needs a signed-in YouTube account (not supported yet).", "age"
    elif "unavailable" in low or "this video is not available" in low or "has been removed" in low:
        msg, code = "This video is unavailable.", "unavailable"
    elif "live event" in low or "premieres in" in low or "is live" in low:
        msg, code = "This is a live stream or premiere that hasn't finished yet.", "live"
    elif any(k in low for k in ("unable to extract", "nsig", "signature", "http error 403", "requested format is not available", "sabr")):
        msg, code = "YouTube changed something and the download engine needs an update.", "update"
    return msg[:300], code


def run_json(cmd, timeout=90):
    p = subprocess.run(cmd, capture_output=True, timeout=timeout, env=tool_env())
    if p.returncode != 0:
        msg, code = friendly_error(p.stderr.decode("utf-8", "replace"))
        raise HelperError(msg, code)
    return json.loads(p.stdout.decode("utf-8", "replace"))


# ---------- info + quality options ----------

def has(codec):
    return codec not in (None, "none", "")


def fsize(f, duration):
    s = f.get("filesize") or f.get("filesize_approx")
    if s:
        return int(s)
    tbr = f.get("tbr") or 0
    return int(tbr * 1000 / 8 * duration) if tbr and duration else 0


def vkey(f):
    return (f.get("height") or 0, f.get("fps") or 0, f.get("tbr") or 0)


def human_codec(vcodec):
    v = str(vcodec or "")
    if v.startswith("avc"):
        return "H.264"
    if v.startswith("vp9") or v.startswith("vp09"):
        return "VP9"
    if v.startswith("av01"):
        return "AV1"
    if v.startswith("hev") or v.startswith("hvc"):
        return "HEVC"
    return v.split(".")[0] or "video"


def build_options(d):
    dur = d.get("duration") or 0
    fs = d.get("formats") or []
    video = [f for f in fs if has(f.get("vcodec")) and not has(f.get("acodec")) and f.get("height")]
    audio = [f for f in fs if has(f.get("acodec")) and not has(f.get("vcodec"))]
    progressive = [f for f in fs if has(f.get("vcodec")) and has(f.get("acodec")) and f.get("height")]

    def best_audio(prefer_m4a=True):
        if not audio:
            return None
        return max(audio, key=lambda f: ((1 if (prefer_m4a and f.get("ext") == "m4a") else 0), f.get("abr") or f.get("tbr") or 0))

    options = []
    a_aac = best_audio(True)

    # 1) best for editing: H.264 MP4 up to 1080p (opens everywhere, incl. Premiere)
    pool = [f for f in video if str(f.get("vcodec", "")).startswith("avc") and f["height"] <= 1080]
    pool = pool or [f for f in video if f["height"] <= 1080] or video
    edit = None
    if pool and a_aac:
        v = max(pool, key=vkey)
        edit = {
            "id": "edit", "kind": "video", "label": "Best for editing",
            "detail": "%dp · MP4 (%s)" % (v["height"], human_codec(v.get("vcodec"))),
            "height": v["height"], "format": "%s+%s" % (v["format_id"], a_aac["format_id"]),
            "size": fsize(v, dur) + fsize(a_aac, dur), "parts": [fsize(v, dur), fsize(a_aac, dur)],
        }
    elif progressive:
        v = max([f for f in progressive if f["height"] <= 1080] or progressive, key=vkey)
        edit = {
            "id": "edit", "kind": "video", "label": "Best for editing",
            "detail": ("%dp · MP4" % v["height"]) if (v.get("width") or 1) >= v["height"] else "%dx%d · MP4" % (v.get("width") or 0, v["height"]),
            "height": v["height"],
            "format": v["format_id"], "size": fsize(v, dur),
        }
    if edit:
        options.append(edit)

    # 2) highest quality, only when it is actually higher than the edit option
    if video and a_aac:
        top = max(video, key=vkey)
        if not edit or top["height"] > edit["height"]:
            codec = human_codec(top.get("vcodec"))
            note = None if codec in ("H.264", "HEVC") else "%s video: plays in QuickTime/VLC; Premiere may need it converted." % codec
            options.append({
                "id": "max", "kind": "video", "label": "Highest quality",
                "detail": "%dp · %s" % (top["height"], codec), "height": top["height"],
                "format": "%s+%s" % (top["format_id"], a_aac["format_id"]),
                "size": fsize(top, dur) + fsize(a_aac, dur), "note": note,
                "parts": [fsize(top, dur), fsize(a_aac, dur)],
            })

    # 3) audio only
    a_best = best_audio(False)
    if a_best:
        options.append({
            "id": "audio", "kind": "audio", "label": "Audio only", "detail": "MP3",
            "height": 0, "format": a_best["format_id"], "size": fsize(a_best, dur),
        })
    return options


def get_info(url):
    yt = find("yt-dlp")
    if not yt:
        raise HelperError("yt-dlp isn't installed. Run the Grab helper installer again.", "missing")
    d = run_json([yt, "-J", "--no-playlist", "--no-warnings", "--", check_url(url)])
    if d.get("_type") == "playlist":
        entries = [e for e in (d.get("entries") or []) if e]
        if not entries:
            raise HelperError("That link is a playlist. Open a single video and try again.")
        d = entries[0]
    if d.get("is_live") or d.get("live_status") in ("is_live", "is_upcoming"):
        raise HelperError("This is a live stream or premiere that hasn't finished yet.", "live")
    options = build_options(d)
    if not options:
        raise HelperError("No downloadable video formats were found for this link.")
    thumbs = [t for t in (d.get("thumbnails") or []) if t.get("url", "").startswith("http") and not t["url"].endswith(".webp")]
    thumb = (max(thumbs, key=lambda t: (t.get("width") or 0)) if thumbs else {}).get("url") or d.get("thumbnail") or ""
    return {
        "videoId": d.get("id"), "title": d.get("title") or "YouTube video",
        "uploader": d.get("uploader") or d.get("channel") or "", "duration": d.get("duration") or 0,
        "thumbnail": thumb, "options": options, "site": SITES[site_of(url)][1],
    }


# ---------- download ----------

def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return 0.0


def cleanup_partial(video_id, out_dir):
    if not video_id or not os.path.isdir(out_dir):
        return
    tag = "[%s]" % video_id
    for name in os.listdir(out_dir):
        if tag in name and (name.endswith((".part", ".ytdl")) or re.search(r"\.f\d+\.\w+(\.part)?$", name)):
            try:
                os.remove(os.path.join(out_dir, name))
            except OSError:
                pass


def download(job):
    jid = job["id"]
    url = check_url(job.get("url", ""))
    fmt = str(job.get("format", ""))
    if not re.match(r"^[\w+\-./]+$", fmt):
        raise HelperError("Bad format.")
    kind = job.get("kind", "video")
    yt, ff = find("yt-dlp"), find("ffmpeg")
    if not yt:
        raise HelperError("yt-dlp isn't installed. Run the Grab helper installer again.", "missing")
    if not ff:
        raise HelperError("ffmpeg isn't installed. Run the Grab helper installer again.", "missing")
    site = site_of(url)
    out_dir = os.path.join(OUT_BASE, site)
    os.makedirs(out_dir, exist_ok=True)
    # TikTok titles are long captions: name those files after the account and video instead
    template = "%(uploader)s_%(id)s.%(ext)s" if site == "tiktok" else "%(title).150B [%(id)s].%(ext)s"

    cmd = [
        yt, "--no-playlist", "--no-warnings", "--no-simulate", "--newline", "--progress", "--no-mtime",
        "--progress-template",
        "download:GRABP|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.filename)s",
        "--print", "after_move:GRABF|%(filepath)s",
        "--ffmpeg-location", os.path.dirname(ff), "-N", "4",
        "-f", fmt, "-o", os.path.join(out_dir, template),
    ]
    if kind == "audio":
        cmd += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
    else:
        cmd += ["--merge-output-format", "mp4/mkv"]
    cmd += ["--", url]

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=tool_env())
    with _procs_lock:
        _procs[jid] = proc
    err_chunks = []
    t = threading.Thread(target=lambda: err_chunks.append(proc.stderr.read().decode("utf-8", "replace")), daemon=True)
    t.start()

    # Progress is weighted by each part's size: the files download one after another
    # (video first, then audio), so part N's share is part N's size / all sizes.
    parts = [num(x) for x in (job.get("parts") or [])] or [num(job.get("totalBytes"))]
    parts = [x if x > 0 else 1.0 for x in parts]
    order = []     # filenames in the order they first appear
    final_path = None
    last_pct = -1
    send({"id": jid, "type": "progress", "percent": 0, "stage": "starting"})
    for raw in proc.stdout:
        line = raw.decode("utf-8", "replace").strip()
        if line.startswith("GRABP|"):
            try:
                _, done, total, est, fname = line.split("|", 4)
            except ValueError:
                continue
            if fname not in order:
                order.append(fname)
            idx = order.index(fname)
            tot = num(total) or num(est)
            frac = min(1.0, num(done) / tot) if tot else 0.0
            weights = parts if idx < len(parts) else [1.0] * (idx + 1)
            all_w = sum(weights) if idx < len(parts) else float(idx + 1)
            pct = int(min(99, (sum(weights[:idx]) + weights[idx] * frac) / all_w * 100))
            pct = max(pct, last_pct)  # never go backwards
            if pct != last_pct:
                last_pct = pct
                send({"id": jid, "type": "progress", "percent": pct, "stage": "downloading" if pct < 98 else "finishing"})
        elif line.startswith("GRABF|"):
            final_path = line[6:]
    code = proc.wait()
    t.join(timeout=2)
    with _procs_lock:
        _procs.pop(jid, None)

    if jid in _cancelled:
        _cancelled.discard(jid)
        cleanup_partial(job.get("videoId"), out_dir)
        send({"id": jid, "type": "cancelled"})
        return
    if code != 0 or not final_path or not os.path.exists(final_path):
        msg, ecode = friendly_error("".join(err_chunks))
        raise HelperError(msg, ecode)
    send({"id": jid, "type": "done", "path": final_path, "size": os.path.getsize(final_path)})


# ---------- housekeeping ----------

def cancel(jid):
    with _procs_lock:
        proc = _procs.get(jid)
    if proc:
        _cancelled.add(jid)
        proc.terminate()


def update_engine():
    yt = find("yt-dlp")
    if not yt:
        raise HelperError("yt-dlp isn't installed.", "missing")
    brew = find("brew")
    if brew and "homebrew" in os.path.realpath(yt).lower():
        cmd = [brew, "upgrade", "yt-dlp"]
    else:
        cmd = [yt, "-U"]
    p = subprocess.run(cmd, capture_output=True, timeout=600, env=tool_env())
    out = (p.stdout + p.stderr).decode("utf-8", "replace").strip()
    version = subprocess.run([yt, "--version"], capture_output=True, env=tool_env()).stdout.decode().strip()
    if p.returncode != 0 and "already" not in out.lower():
        raise HelperError("Update failed: " + out[-200:])
    return version


def reveal(path):
    real = os.path.realpath(path or "")
    if not real.startswith(os.path.realpath(OUT_BASE) + os.sep) or not os.path.exists(real):
        raise HelperError("That file isn't in your Grab folder any more.")
    subprocess.run(["open", "-R", real])


def handle(msg):
    mid, mtype = msg.get("id"), msg.get("type")
    try:
        if mtype == "ping":
            yt, ff = find("yt-dlp"), find("ffmpeg")
            version = ""
            if yt:
                version = subprocess.run([yt, "--version"], capture_output=True, env=tool_env()).stdout.decode().strip()
            send({"id": mid, "type": "pong", "helper": VERSION, "ytdlp": version, "ffmpeg": bool(ff), "outDir": OUT_BASE})
        elif mtype == "info":
            send({"id": mid, "type": "info", "info": get_info(msg.get("url", ""))})
        elif mtype == "download":
            download(msg)
        elif mtype == "cancel":
            cancel(msg.get("target"))
        elif mtype == "update":
            send({"id": mid, "type": "updated", "ytdlp": update_engine()})
        elif mtype == "reveal":
            reveal(msg.get("path"))
            send({"id": mid, "type": "revealed"})
        else:
            raise HelperError("Unknown request: %s" % mtype)
    except HelperError as e:
        send({"id": mid, "type": "error", "message": str(e), "code": e.code})
    except subprocess.TimeoutExpired:
        send({"id": mid, "type": "error", "message": "That took too long. Check your internet and try again."})
    except Exception as e:  # never let the helper die silently
        send({"id": mid, "type": "error", "message": "Helper problem: %s" % e})


def main():
    while True:
        msg = read()
        if msg is None:
            break
        threading.Thread(target=handle, args=(msg,), daemon=True).start()
    with _procs_lock:  # Chrome closed the connection: stop any running downloads
        for p in _procs.values():
            try:
                p.terminate()
            except OSError:
                pass


if __name__ == "__main__":
    main()
