# Publishing Grab to the Chrome Web Store

Your own copy (the full one, with YouTube) stays exactly as it is. The store package is **generated** from the same source, so a fix you make once reaches both.

## 1. Build the store package
```bash
cd ~/development/grab-extension
python3 store/build.py
```
This writes:
- `store/dist/grab-store/` – the folder to test with **Load unpacked**
- `store/dist/grab-store-<version>.zip` – the file to upload

The build checks itself and stops if anything is wrong (leftover YouTube code, missing files, an API used without its permission, a syntax error, `<all_urls>` creeping back in).

## 2. Test the store version
1. In `chrome://extensions`, **turn off your full Grab** (two copies would both add buttons to the page).
2. **Load unpacked** → choose `store/dist/grab-store`.
3. Try: the icon on a TikTok/Instagram/X/LinkedIn video; the on-page button; paste-a-link; the side panel on a normal website (click the icon first); the shortcut.
4. Turn the full version back on when you're done.

## 3. Prepare what the store asks for
- Pick a final **name** and check it is free → `python3 store/build.py --name "Your Name"`.
- Put your contact email into `store/PRIVACY.html` and **host it on a public address**. Easiest: a GitHub repository with Pages turned on, or any page on your own site. You need the final URL.
- The **screenshots** and **promo tiles** are already made in `store/assets/png/` (see `LISTING.md`). If you change the name,
  UI or colours, remake them with `python3 store/build.py && python3 store/assets/make.py`.

## 4. Submit
1. Go to the Chrome Web Store Developer Dashboard and sign in with the Google account that will own the extension.
2. Pay the one-time **$5** registration fee (verify your email; turn on 2-step verification).
3. **New item** → upload the `.zip`.
4. Fill in the listing from `LISTING.md`: description, category, screenshots, single purpose, each permission's justification, privacy policy URL, data-use answers.
5. **Submit for review.** Choose "publish automatically after approval" or "I'll publish myself".

## 5. After approval
- Updates: raise `"version"` in `manifest.json`, run `python3 store/build.py`, upload the new zip.
- Your **full** version keeps working from the folder as before; the store gives its own extension ID, which is separate.

## What's different in the store version
| | Your full version | Store version |
|---|---|---|
| YouTube + helper app | ✅ | ❌ removed |
| Fill link from clipboard | ✅ | ❌ removed (you paste it) |
| Runs on every website automatically | ✅ | ❌ only the 4 supported sites; other sites work after you click the icon |
| Reads all sites' history/tab addresses (`tabs`) | ✅ | ❌ uses `activeTab` instead |
| Pasted links | any site | TikTok, Instagram, X, LinkedIn |
| File sizes in the side panel on other sites | ✅ | may show "— KB" (needs broad access) |
| Fixed extension ID, native-messaging helper | ✅ | ❌ |

## If the store says no
- Read the rejection reason; fix and resubmit (that's normal for a first submission).
- Fallback that needs no approval: put the folder on GitHub as a zip with the "Load unpacked" steps. It works for friends and other editors, just with a developer-mode warning in Chrome.
- YouTube can't go in the store. A public YouTube version would need its own installer for the helper (a signed, notarised Mac app – Apple Developer account, $99/yr – and a Windows one) and would be distributed outside the store.
