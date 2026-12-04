# Contributing to Grab

Thanks for helping. Grab is a small Manifest V3 Chrome extension, and most changes are fixes to the site extractors when Instagram, TikTok, X or LinkedIn change their pages.

## Setup
1. Clone the repo and open `chrome://extensions`.
2. Turn on **Developer mode**, click **Load unpacked**, and choose the repo folder.
3. After editing a file, press reload on Grab's card and refresh the open tabs.

## Where things live
- `extract.js` – per-site extractors (the file that breaks most often)
- `background.js` – downloads, link resolving, messaging
- `content.js` / `hook.js` – the on-page Download button and page-data hooks
- `youtube.js`, `helper/` – optional YouTube support via a local yt-dlp helper
- `store/` – Chrome Web Store build (`python3 store/build.py`)

## Pull requests
- Keep each PR focused on one site or one fix, and describe how you tested it (site, post type, result).
- Don't add tracking, remote code, or extra permissions without discussing it in an issue first.
- Only download content you have the right to use.

## Reporting bugs
Open an issue with the site, the link type (post, reel, carousel, video), your Chrome version, and what Grab showed instead.
