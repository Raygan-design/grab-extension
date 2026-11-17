#!/bin/bash
# Removes the Grab helper registration from your browsers. Leaves yt-dlp/ffmpeg and your downloads alone.
NAME="com.grab.media_helper"
SUPPORT="${GRAB_SUPPORT_DIR:-$HOME/Library/Application Support}"   # (override is for testing)
for dir in \
  "$SUPPORT/Google/Chrome/NativeMessagingHosts" \
  "$SUPPORT/Google/Chrome Beta/NativeMessagingHosts" \
  "$SUPPORT/BraveSoftware/Brave-Browser/NativeMessagingHosts" \
  "$SUPPORT/Microsoft Edge/NativeMessagingHosts" \
  "$SUPPORT/Chromium/NativeMessagingHosts" \
  "$SUPPORT/Arc/User Data/NativeMessagingHosts"; do
  if [ -f "$dir/$NAME.json" ]; then
    rm "$dir/$NAME.json" && echo "Removed from $dir"
  fi
done
echo "Done. YouTube downloads in Grab will stop working until you run install.sh again."
