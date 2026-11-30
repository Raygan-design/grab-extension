# Grab – Media Downloader (Chrome extension)

Download images and videos from any site in full quality.
Instagram and TikTok videos save as the original file, without the TikTok watermark.

## Install (once)

1. Open `chrome://extensions` in Chrome (Arc, Brave and Edge work too).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `grab-extension` folder.
4. Pin Grab to the toolbar (puzzle icon → pin).

Keep the folder where it is: Chrome loads the extension from it.
After you change any file, press the reload ↻ icon on Grab's card in `chrome://extensions`, then refresh the open tabs.

## Use

**One click (the main way)** – watching a video on TikTok, Instagram or any site? Click the Grab icon.
It shows the video you're watching with one **Download** button (plus size, resolution and "No watermark").

**Paste a link** – copied a link in another app (WhatsApp, the TikTok app, etc.)? Open the Grab popup:
the link is already filled in from your clipboard – press **Get**, check the preview, then **Download**.
Works with TikTok, Instagram, X and LinkedIn post links. Grab never opens a tab if it can avoid it. In order: a tab where that post is already open; X's public embed data (X);
Instagram's own post data through an open Instagram tab (your login); your helper app (TikTok). Only if none of that
works does it open the post in a quiet background tab, read it, and close it again.

**YouTube** – needs a one-time setup (see below). On any YouTube page, hover a video thumbnail (or the player) and press
**Download** – the popup opens for that video. You can also open a video and click the Grab icon, or paste a
YouTube link into the popup. Pick a quality (default: **Best for editing** = H.264 MP4 up to 1080p, opens in Premiere),
press **Download**, and watch the progress bar. It keeps going if you close the popup, and you get a notification when
it's saved to `Downloads/Grab/youtube`. Choices: Best for editing, Highest quality (up to 4K, VP9 – may need converting
for Premiere), Audio only (MP3).

**Shortcut** – press **⌥⇧D** (Option+Shift+D) to save what's on screen without opening anything.
Change it at `chrome://extensions/shortcuts`.

**Everything on a page** – in the popup, click *Grab everything on this page*. The side panel lists every image and video on the page with
format, dimensions and file size. Filter by type or size, click cards to select, then **Download selected**,
or use the ⬇ on a single card. It updates by itself as you scroll Instagram/TikTok.

**Pictures and videos, fast** – on Instagram, Grab reads the page's data as soon as it loads and, the moment you point at
a picture, asks Instagram for that post's original files (every slide of a carousel, the video at full size), so the
Download button is instant and always saves the full-size file. The popup shows the picture you were last pointing at.
On every other website the button also appears on large pictures (turn that off in ⚙ → "…also on pictures on other
websites"); it picks the full-size file behind a thumbnail link, the biggest `srcset` entry, or the real lazy-loaded image.

**Download button on the page** – on Instagram, TikTok, X and LinkedIn, hover a video or photo and click **Download**.
It opens the Save dialog so you choose the folder.
On other sites the button appears on videos that are plain files. Turn it off in the panel's settings (⚙).

Files go to `Downloads/Grab/<site>/`, named after the account and post, e.g. `Grab/tiktok/creator_7351234567890.mp4`.

## How it gets the clean files

- **TikTok**: the site's own data has two video links. `downloadAddr` has the watermark;
  `playAddr` (what the player streams) does not. Grab saves `playAddr`.
- **Instagram**: Grab reads the post data and picks the largest `video_versions` / `image_versions2` entry
  (usually 1080–1440px). Carousels are split into one file per slide.
- **X**: picks the highest-bitrate MP4 from the post data; photos are saved at original size (`name=orig`).
- **LinkedIn**: videos are streamed in short pieces (each with picture + sound); Grab joins the best-quality pieces into one MP4.
  Let the video play for a second first so LinkedIn loads it.
- **Everywhere else**: the largest `srcset` image, `<video>` files, page preview images (og:image) and CSS backgrounds.

## Limits

- Instagram/TikTok change their sites often; if something stops working, the extractor is in `extract.js`.
- Some Instagram reels only exist as split audio/video streams. If a reel won't download, open the post page and try again.
- In an Instagram carousel with several videos, the on-page button saves all of that post's videos.
- YouTube can't be read by an extension alone (it scrambles its links), so it uses the Grab helper app below.
- Instagram's single-file videos top out at 720p; higher versions are split into separate picture and sound streams.
- Only download content you have the right to use.

## YouTube helper (one-time setup)

YouTube is downloaded by a small helper on your Mac that uses **yt-dlp** and **ffmpeg** (already installed here).
After loading/reloading the extension, run this once in Terminal:

```bash
bash ~/development/grab-extension/helper/install.sh
```

It installs yt-dlp/ffmpeg with Homebrew if missing and tells Chrome (and Brave/Edge/Arc if present) that Grab may use the
helper. Run it again if you move the `grab-extension` folder. To remove it: `bash helper/uninstall.sh`.

- If YouTube stops working one day, open a video in Grab and press **Update the YouTube engine** (or run `brew upgrade yt-dlp`).
- Age-restricted, private and members-only videos aren't supported yet (they need your YouTube login).
- Live streams and premieres can't be saved until they've finished.
- 4K files are big (200 MB – 1 GB+ for a 3–4 minute video). Check your free disk space first.

## Publishing to the Chrome Web Store

A store-safe package (no YouTube, no helper app, no clipboard reading, narrower permissions) is generated from this same
source: `python3 store/build.py`. See `store/PUBLISHING.md` for the steps, `store/LISTING.md` for the listing text and
permission justifications, `store/PRIVACY.html` for the privacy policy, and `store/assets/png/` for the ready-made screenshots and promo images (`python3 store/assets/make.py` remakes them). Code for the YouTube/clipboard features is
tagged with `@strip-...` comments; those lines are removed from the store build automatically.
