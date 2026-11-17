#!/bin/bash
# Grab helper installer (macOS). Safe to run again any time – after moving the folder, too.
#
# What it does:
#   1. makes sure yt-dlp and ffmpeg are installed (with Homebrew, if they are missing)
#   2. tells Chrome (and Brave / Edge / Arc / Chromium, if you have them) that Grab may talk to the helper
#
# Remove it again:  bash uninstall.sh   (in this folder)

set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
EXT_DIR="$(dirname "$HERE")"
HOST_PATH="$HERE/grab_host.py"
NAME="com.grab.media_helper"

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$*"; exit 1; }

say "Grab helper setup"

# --- 1. tools ---------------------------------------------------------------
[ -x /usr/bin/python3 ] || fail "Python 3 is missing. Run: xcode-select --install   then run this again."
chmod +x "$HOST_PATH"
ok "Python 3 found"

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.grab/bin:$PATH"
need=()
command -v yt-dlp >/dev/null || need+=(yt-dlp)
command -v ffmpeg >/dev/null || need+=(ffmpeg)
if [ ${#need[@]} -gt 0 ]; then
  command -v brew >/dev/null || fail "Missing: ${need[*]}. Install Homebrew first (https://brew.sh), then run this again."
  say "Installing ${need[*]} with Homebrew (this can take a few minutes)…"
  brew install "${need[@]}"
fi
ok "yt-dlp $(yt-dlp --version) and ffmpeg are installed"

# --- 2. allow the extension ----------------------------------------------------
ORIGINS="$(/usr/bin/python3 - "$EXT_DIR" "$@" <<'PY'
import base64, hashlib, json, sys
ext_dir, extra = sys.argv[1], sys.argv[2:]
def cid(b): return ''.join(chr(97 + int(c, 16)) for c in hashlib.sha256(b).hexdigest()[:32])
ids = [cid(ext_dir.encode())]                     # ID Chrome gives an unpacked extension from its folder
try:
    key = json.load(open(ext_dir + '/manifest.json')).get('key')
    if key: ids.append(cid(base64.b64decode(key)))  # the fixed ID from the manifest key
except Exception:
    pass
ids += extra
print(json.dumps(['chrome-extension://%s/' % i for i in dict.fromkeys(ids)]))
PY
)"

write_manifest() {
  local dir="$1"
  mkdir -p "$dir"
  cat > "$dir/$NAME.json" <<EOF
{
  "name": "$NAME",
  "description": "Grab helper – saves YouTube videos with yt-dlp",
  "path": "$HOST_PATH",
  "type": "stdio",
  "allowed_origins": $ORIGINS
}
EOF
  ok "Registered with $2"
}

SUPPORT="${GRAB_SUPPORT_DIR:-$HOME/Library/Application Support}"   # (override is for testing)
write_manifest "$SUPPORT/Google/Chrome/NativeMessagingHosts" "Google Chrome"
[ -d "$SUPPORT/Google/Chrome Beta" ]               && write_manifest "$SUPPORT/Google/Chrome Beta/NativeMessagingHosts" "Chrome Beta"
[ -d "$SUPPORT/BraveSoftware/Brave-Browser" ]      && write_manifest "$SUPPORT/BraveSoftware/Brave-Browser/NativeMessagingHosts" "Brave"
[ -d "$SUPPORT/Microsoft Edge" ]                   && write_manifest "$SUPPORT/Microsoft Edge/NativeMessagingHosts" "Microsoft Edge"
[ -d "$SUPPORT/Chromium" ]                         && write_manifest "$SUPPORT/Chromium/NativeMessagingHosts" "Chromium"
[ -d "$SUPPORT/Arc/User Data" ]                    && write_manifest "$SUPPORT/Arc/User Data/NativeMessagingHosts" "Arc"

# --- 3. quick self-test ---------------------------------------------------------
/usr/bin/python3 - "$HOST_PATH" <<'PY' && ok "Helper starts and answers" || fail "The helper did not start. Send this error to Claude."
import json, struct, subprocess, sys
p = subprocess.Popen([sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
d = json.dumps({"id": "t", "type": "ping"}).encode()
p.stdin.write(struct.pack("=I", len(d)) + d); p.stdin.flush()
n = struct.unpack("=I", p.stdout.read(4))[0]
r = json.loads(p.stdout.read(n)); p.stdin.close()
sys.exit(0 if r.get("type") == "pong" else 1)
PY

echo
say "Done."
echo "  Now open the Grab popup on a YouTube video, or paste a YouTube link in it."
echo "  Videos are saved to ~/Downloads/Grab/youtube"
