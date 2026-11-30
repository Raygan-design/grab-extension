#!/usr/bin/env python3
"""Builds the Chrome Web Store package of Grab from the main source.

    python3 store/build.py                       # build with the default working name
    python3 store/build.py --name "My Name"      # build with another store name

Differences from your own (full) version:
  * no YouTube / helper app / native messaging      (code tagged  @strip-*:youtube)
  * no clipboard reading                            (code tagged  @strip-*:clipboard)
  * no "pictures on every website" setting          (code tagged  @strip-*:allsites)
  * no fixed extension "key" (the store assigns the ID)
  * narrower permissions: no <all_urls>, no "tabs"; uses "activeTab" + the supported sites only
  * store-safe name and description

The result is store/dist/grab-store/ (to test with "Load unpacked") and
store/dist/grab-store-<version>.zip (to upload). The build checks itself and stops on any problem.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DIST = os.path.join(HERE, "dist")
OUT = os.path.join(DIST, "grab-store")

STRIP = {"youtube", "clipboard", "allsites"}
FILES = [
    "background.js", "content.js", "extract.js", "hook.js", "offscreen.html", "offscreen.js",
    "panel.html", "panel.css", "panel.js", "popup.html", "popup.css", "popup.js",
]
DEFAULT_NAME = "Grab Media Saver"
DESCRIPTION = ("Save images and videos you have the right to use from the pages you visit. "
               "One click, no account, nothing leaves your computer.")

SITES = [
    "*://*.instagram.com/*", "*://*.tiktok.com/*", "*://*.x.com/*",
    "*://*.twitter.com/*", "*://*.linkedin.com/*",
]
CDNS = [
    "*://*.cdninstagram.com/*", "*://*.fbcdn.net/*",
    "*://*.tiktokcdn.com/*", "*://*.tiktokcdn-us.com/*", "*://*.tiktokcdn-eu.com/*",
    "*://*.tiktokv.com/*", "*://*.tiktokv.us/*", "*://*.byteoversea.com/*",
    "*://*.ibyteimg.com/*", "*://*.muscdn.com/*",
    "*://*.twimg.com/*", "*://*.licdn.com/*",
]
DROP_PERMISSIONS = {"nativeMessaging", "notifications", "clipboardRead", "tabs"}
ADD_PERMISSIONS = ["activeTab"]

MARK = re.compile(r"@strip-(start|end|line):(\w+)")


def strip_markers(text, names, filename):
    """Remove tagged lines and regions; fail on unbalanced markers."""
    out, open_region = [], None
    for n, line in enumerate(text.split("\n"), 1):
        m = MARK.search(line)
        if m:
            kind, name = m.groups()
            if name not in STRIP:
                raise SystemExit("%s:%d unknown marker name %r" % (filename, n, name))
            if kind == "start":
                if open_region:
                    raise SystemExit("%s:%d nested @strip-start" % (filename, n))
                open_region = name
                continue
            if kind == "end":
                if open_region != name:
                    raise SystemExit("%s:%d @strip-end:%s without matching start" % (filename, n, name))
                open_region = None
                continue
            if kind == "line":
                if name in names:
                    continue
                out.append(MARK.sub("", line).rstrip())
                continue
        if open_region and open_region in names:
            continue
        out.append(line)
    if open_region:
        raise SystemExit("%s: @strip-start:%s never closed" % (filename, open_region))
    return "\n".join(out)


def build_manifest(name):
    m = json.load(open(os.path.join(ROOT, "manifest.json")))
    m.pop("key", None)
    m["name"] = name
    m["short_name"] = name[:12].strip()
    m["description"] = DESCRIPTION
    assert len(DESCRIPTION) <= 132, "description is %d chars (limit 132)" % len(DESCRIPTION)
    perms = [p for p in m["permissions"] if p not in DROP_PERMISSIONS]
    m["permissions"] = perms + [p for p in ADD_PERMISSIONS if p not in perms]
    m["host_permissions"] = SITES + CDNS
    for cs in m["content_scripts"]:
        cs["matches"] = list(SITES)
        cs["js"] = [j for j in cs["js"] if j not in ("ytcommon.js", "youtube.js")]
    m["action"]["default_title"] = "Save the video or photo you're looking at"
    # the popup is the main way in; default_popup stays. Keep the shortcut description generic.
    return m


def check(out_dir, manifest):
    problems = []
    # 1) nothing from the removed features is left behind
    banned = re.compile(r"youtube|youtu\.be|ytcommon|native ?messaging|connectNative|clipboard|helper app", re.I)
    for fn in os.listdir(out_dir):
        p = os.path.join(out_dir, fn)
        if os.path.isfile(p) and fn.endswith((".js", ".html", ".css", ".json")):
            for n, line in enumerate(open(p, encoding="utf-8"), 1):
                if banned.search(line):
                    problems.append("%s:%d still mentions a removed feature: %s" % (fn, n, line.strip()[:90]))
    # 2) syntax of every script
    for fn in sorted(os.listdir(out_dir)):
        if fn.endswith(".js"):
            r = subprocess.run(["node", "--check", os.path.join(out_dir, fn)], capture_output=True, text=True)
            if r.returncode:
                problems.append("syntax error in %s: %s" % (fn, r.stderr.strip()[:200]))
    # 3) every file the manifest / pages point at exists
    def need(rel, who):
        if not os.path.exists(os.path.join(out_dir, rel)):
            problems.append("%s points at missing file %s" % (who, rel))
    need(manifest["background"]["service_worker"], "manifest background")
    need(manifest["side_panel"]["default_path"], "manifest side_panel")
    need(manifest["action"]["default_popup"], "manifest popup")
    for cs in manifest["content_scripts"]:
        for j in cs["js"]:
            need(j, "manifest content_scripts")
    for size, rel in manifest["icons"].items():
        need(rel, "manifest icons")
    for fn in os.listdir(out_dir):
        if fn.endswith(".html"):
            html = open(os.path.join(out_dir, fn), encoding="utf-8").read()
            for rel in re.findall(r'(?:src|href)="([^"#]+)"', html):
                if not rel.startswith(("http", "data:")):
                    need(rel, fn)
    # 4) permissions: nothing broad, nothing unused-but-risky, every API used is declared
    if "<all_urls>" in json.dumps(manifest):
        problems.append("<all_urls> is still in the manifest")
    declared = set(manifest["permissions"])
    api_perm = {
        "scripting": "scripting", "storage": "storage", "downloads": "downloads", "sidePanel": "sidePanel",
        "offscreen": "offscreen", "declarativeNetRequest": "declarativeNetRequestWithHostAccess",
        "notifications": "notifications", "tabs": None, "windows": None, "runtime": None, "commands": None,
        "action": None, "permissions": None,
    }
    used = set()
    for fn in os.listdir(out_dir):
        if fn.endswith(".js"):
            used |= set(re.findall(r"chrome\.(\w+)", open(os.path.join(out_dir, fn), encoding="utf-8").read()))
    for api in sorted(used):
        if api not in api_perm:
            problems.append("chrome.%s is used but unknown to this check – review it" % api)
        elif api_perm[api] and api_perm[api] not in declared:
            problems.append("chrome.%s is used but permission %r is not declared" % (api, api_perm[api]))
    unused = [p for p in declared if p not in {v for v in api_perm.values() if v} | {"activeTab"}]
    for p in unused:
        problems.append("permission %r is declared but not used" % p)
    return problems


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default=DEFAULT_NAME)
    args = ap.parse_args()

    if os.path.basename(OUT) != "grab-store" or not OUT.startswith(os.path.join(HERE, "dist")):
        raise SystemExit("refusing to clear unexpected folder: " + OUT)
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)  # only ever this script's own output folder
    os.makedirs(os.path.join(OUT, "icons"))

    for fn in FILES:
        text = open(os.path.join(ROOT, fn), encoding="utf-8").read()
        text = strip_markers(text, STRIP, fn)
        if fn == "popup.html":  # generic hint: store images shouldn't show other companies' names
            old = 'placeholder="Paste a link \u2013 TikTok, Instagram, X\u2026"'
            assert old in text, "popup placeholder changed - update store/build.py"
            text = text.replace(old, 'placeholder="Paste a link to a post"')
        open(os.path.join(OUT, fn), "w", encoding="utf-8").write(text)
    for fn in sorted(os.listdir(os.path.join(ROOT, "icons"))):
        if fn.endswith(".png"):
            shutil.copy(os.path.join(ROOT, "icons", fn), os.path.join(OUT, "icons", fn))

    manifest = build_manifest(args.name)
    json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    open(os.path.join(OUT, "manifest.json"), "a").write("\n")

    problems = check(OUT, manifest)
    if problems:
        print("BUILD CHECK FAILED:")
        for p in problems:
            print("  -", p)
        sys.exit(1)

    zip_path = os.path.join(DIST, "grab-store-%s.zip" % manifest["version"])
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for dirpath, _, files in os.walk(OUT):
            for f in sorted(files):
                full = os.path.join(dirpath, f)
                z.write(full, os.path.relpath(full, OUT))
    size = os.path.getsize(zip_path)
    print("OK  %s v%s" % (manifest["name"], manifest["version"]))
    print("    permissions     :", ", ".join(manifest["permissions"]))
    print("    host access     : %d patterns (supported sites + their media servers)" % len(manifest["host_permissions"]))
    print("    test folder     :", OUT)
    print("    upload this zip :", zip_path, "(%.0f KB)" % (size / 1024))


if __name__ == "__main__":
    main()
