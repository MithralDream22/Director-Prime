<p align="center">
  <img src="icons/icon.svg" width="96" height="96" alt="Director Prime icon">
</p>

<h1 align="center">Director Prime</h1>

<p align="center">
  Caption clips: crop and trim videos, GIFs and images, add caption bands, free text, speech bubbles and timed subtitles,<br>
  and export GIFs, videos or images — with a library that remembers which clips you already used.
</p>

Director Prime is the successor of Clip Captioner. It runs as a Linux desktop app (AppImage) and as an Android app (landscape, like Comix Assembly). Videos are exported as **GIFs** by default; MP4, WebM and images are there too.

## Mission

Director Prime is free and open-source software, built on the work of others. This is how we see that.

### Not theft

Everything changed or written here goes back to the public under FOSS licenses, the same way it reached us. Director Prime is published under the most permissive license its components allow.

### Not plagiarism

Credit belongs to the people whose work this stands on. Every project Director Prime builds on is listed below with its authors, its license and, where one exists, a way to support it. We take no glory for ourselves.

### Why bother

FOSS has had an ergonomics problem for decades: the code underneath is solid, but the interfaces on top often don't respect the user's time or intelligence. Gardiner Bryant puts it well in [Hammers Without Handles](https://gardinerbryant.com/hammers-without-handles-linux-ux-sucks/). Free software can compete with the best proprietary apps once its interfaces are designed with purpose, instead of resembling the controls of a German WW1 nuclear submarine. Director Prime is that attempt for captioning clips.

### Credits

| Project | Author(s) | License | Support / donate |
|---|---|---|---|
| Clip Captioner — the workflow this app grew from: trimming with In/Out, caption bands sized by the picture's shorter side, band and text style presets, colour swatches from the picture, per-word formatting, the GIF presets and dither choices | MithralDream22 | unpublished; reused by its author | — |
| [Comix Assembly](https://github.com/MithralDream22/Comix-Assembly-) — speech-bubble geometry (`js/bubbles.js`, `js/geom.js`), the editor layout with tool column, side tabs and floating bar, the Electron and Capacitor shells and build workflow | MithralDream22 | MIT | — |
| Speech Bubble plug-in for GIMP — cloud bumps spread by arc length, tapered tails, bubble size with a minimum padding (through Comix Assembly) | MithralDream22 | unpublished; reused by its author | — |
| [NAI Dreamweaver Studio](https://github.com/MithralDream22/NAI-Dreamweaver-Studio) — the look of the controls, the bubble shape set, the default NovelAI Night theme | MithralDream22 | GPL-3.0 (the parts reused here are relicensed as MIT by their author) | — |
| [AI Atelier](https://github.com/MithralDream22/ai-atelier) — the library / project view: status filters, projects, folders, the details panel | MithralDream22 | MIT | — |
| [TrueScribe](https://github.com/MithralDream22/TrueScribe) — the themes (gradients and star backdrop) | MithralDream22 | MIT | — |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) — reading and writing MP4 / WebM, decoding video frames, encoding video and sound (bundled as `vendor/mediabunny.min.mjs`) | Vanilagy and contributors | MPL-2.0 (the file stays under MPL-2.0) | [GitHub Sponsors](https://github.com/sponsors/Vanilagy) |
| [gifenc](https://github.com/mattdesl/gifenc) — GIF file writing (LZW) and palette quantisation | Matt DesLauriers | MIT | [GitHub Sponsors](https://github.com/sponsors/mattdesl) |
| [omggif](https://github.com/deanm/omggif) — GIF decoding | Dean McNamee | MIT | — |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) — downloading posts on the desktop (your system's copy, or the official build fetched on request; not bundled) | yt-dlp contributors | Unlicense | — |
| [FxEmbed / fxtwitter](https://github.com/FxEmbed/FxEmbed) — the public API that finds the video, GIF or pictures of an X/Twitter post (a free third-party service) | FxEmbed contributors | MIT | [GitHub Sponsors](https://github.com/sponsors/dangeredwolf) |
| [Bluesky / AT Protocol](https://atproto.com) — the open API used to find Bluesky posts and download the original uploads | Bluesky Social PBC and contributors | MIT / Apache-2.0 | — |
| [Gifski](https://gif.ski) — optional extra GIF encoder on the desktop, used only if you installed it yourself (not bundled) | Kornel Lesiński | AGPL-3.0 | [gif.ski](https://gif.ski) |
| [Electron](https://www.electronjs.org) and [electron-builder](https://www.electron.build) — the Linux desktop app | OpenJS Foundation and contributors; electron-builder contributors | MIT | [OpenJS Foundation](https://openjsf.org) |
| [Capacitor](https://capacitorjs.com) — the Android app | Ionic and Capacitor contributors | MIT | [GitHub Sponsors](https://github.com/sponsors/ionic-team) |
| [Anton](https://github.com/googlefonts/AntonFont) — meme captions (bundled) | Vernon Adams | SIL OFL 1.1 | — |
| [Barlow](https://github.com/jpt/barlow) — clean captions and subtitles (bundled) | Jeremy Tribby | SIL OFL 1.1 | — |
| [Comic Neue](https://github.com/crozynski/comicneue), [Bangers](https://fonts.google.com/specimen/Bangers), [Patrick Hand](https://fonts.google.com/specimen/Patrick+Hand), [Kalam](https://fonts.google.com/specimen/Kalam) — comic lettering (bundled) | Craig Rozynski; Vernon Adams; Patrick Wagesreiter; Indian Type Foundry | SIL OFL 1.1 | [comicneue.com](https://comicneue.com), [indiantypefoundry.com](https://www.indiantypefoundry.com) |
| [Fontsource](https://fontsource.org) — packaging of the fonts above | Fontsource contributors | MIT | [Open Collective](https://opencollective.com/fontsource) |

Director Prime's own source code is MIT. The fonts keep their SIL Open Font License (`LICENSES/`); Mediabunny, gifenc and omggif keep theirs (`vendor/`).

---

## Running it

### Linux desktop app (AppImage)

1. Download `Director-Prime-<version>-x86_64.AppImage` from the [Releases](../../releases) page.
2. Make it executable (`chmod +x Director-Prime-*.AppImage`, or *Properties → Allow executing as program*) and run it.
3. Optional: [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) adds it to your application menu.
4. Optional: `sudo pacman -S gifski` adds Gifski as a second GIF encoder in the export dialog.

**If it does not start:** *"AppImages require FUSE"*: install `fuse2` (Arch/EndeavourOS) or `libfuse2`; or run it with `--appimage-extract-and-run`. *Sandbox error*: run it with `--no-sandbox`.

Build it yourself with Node.js 22: `npm ci && npm run dist` (the AppImage lands in `dist/`). `npm start` runs it without packaging. Pushing a tag such as `v0.1.0` makes GitHub Actions build the AppImage and the APK and attach them to a release.

### Android app (APK)

1. Download `Director-Prime-<version>-android.apk` from the Releases page (or from the latest run in the Actions tab).
2. Open it on the phone and allow installing from this source when Android asks.
3. On first start, **📂 Choose a folder** (in the details panel or ☰ Settings), for example `Movies/Director Prime`. Director Prime creates `Inbox` and `Exports` in it. Until you do, files are kept inside the app.

The app runs in landscape. Panels open over the picture on small screens (◧ in the tool column). Two fingers pan and zoom the picture. Exports are saved to the Exports folder and can be shared from the result card. The back button closes dialogs, then goes from the editor to the library.

**Building the APK:** `npm ci && npm run android:apk` (needs JDK 21 and the Android SDK). Signing works as in Comix Assembly: add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` as repository secrets, or the workflow makes a debug-signed APK.

### Web version

A static page with no build step: run any static server in this folder (`python3 -m http.server 8000`) and open <http://localhost:8000>. Files are kept in the browser's storage.

---

## The library (project view)

```
Director Prime/            ← ~/Videos/Director Prime on the desktop; a folder you pick on Android
  Inbox/                   ← put videos, GIFs and images here (sub-folders included)
  Exports/                 ← finished files land here
  library.json             ← used marks, projects, export records, drafts
```

- New files in the Inbox show up by themselves on the desktop. **⇩ Import**, dropping files on the window, or pasting copies them into the Inbox. You can add more source folders (＋ Folder).
- **Unused / Used / With a draft / All sources** filter the sources. A source becomes **Used** as soon as you export from it, and is shown greyed with a ✓ Used badge. *Mark unused* makes it available again.
- Files are recognised by their content (a fingerprint of the size and the first and last 64 KB), so a copy or a renamed file of a used clip counts as used too, on every device.
- **Exports** lists everything exported, with the source each file was made from.
- **Projects** group sources and exports; pick one in the details panel.
- Sync the main folder (Syncthing, Nextcloud…) between the PC and the phone and both share the same library: `library.json` is merged entry by entry, newest change wins.

## Downloading posts (🔗 Link)

Paste the link of a post and its video, GIF or pictures are downloaded into the Inbox, ready to caption. Press **🔗 Link** in the library, or just paste a link anywhere in the library. On Android, use **Share → Director Prime** in the X, Bluesky or any other app.

- **Desktop:** uses [yt-dlp](https://github.com/yt-dlp/yt-dlp), so X/Twitter, Bluesky, Reddit, Tumblr, Instagram and many more sites work. Install it with `sudo pacman -S yt-dlp` (keep it updated with the system), or press *⇩ Get yt-dlp* in the link dialog to fetch the official build (it then has its own *⟳ Update* button). Some sites need `ffmpeg` to join picture and sound. *Sign in as* lets yt-dlp use your logins from a browser for posts that need you to be signed in. Posts yt-dlp can't fetch (X or Bluesky posts with pictures only) go the Android way below.
- **Android:** Bluesky posts come from Bluesky's open API, as the original upload from the poster's server. X/Twitter posts come through the free [fxtwitter](https://github.com/FxEmbed/FxEmbed) API, a third-party service that can change or stop working. Direct links to media files work too. Other sites aren't supported on Android.
- X "GIFs" are really short MP4 videos, so they arrive as videos; exporting them as GIFs is the default anyway.
- Each file remembers the post it came from (shown in the details panel). Pasting a post you already downloaded warns you, and tells you whether that file is already used.
- Private, deleted and age-restricted posts can't be downloaded without signing in. Credit the people whose clips you caption when you repost them.

## The editor

**Crop · Caption · Subtitles** along the top; the timeline under the picture for videos and GIFs. Every edit is saved as a draft, so you can leave and come back.

- **Crop:** aspect presets (Free, Original, 1:1, 4:5, 9:16, 16:9, 4:3, 3:2), drag the frame or its handles (Alt ignores the ratio), turn 90°, mirror.
- **Trim:** drag the handles on the timeline, or **I** / **O** at the playhead. **Space** plays the trimmed part on a loop; **GIF fps** plays the preview at the GIF's frame rate.
- **Caption bands:** Clean caption, Top title, Bottom band, Polaroid, Even frame, Side panel, Left note — or set each side yourself. Sizes follow the picture's shorter side, so a caption looks the same at any GIF width. Colours can be picked from swatches taken from the picture. A caption **in a band** is centred in it and shrinks to fit; drag it out to place it freely.
- **Text anywhere:** drag to move, side handles to set the wrap width, the corner to resize, the round knob to turn (Shift: 15° steps). Styles: Meme, Clean caption, Bold title, Elegant serif, Label, Subtitle, Comic, Shout; font, size, colour, outline, shadow, background box, alignment (incl. justify), line and letter spacing.
- **Per-word formatting:** select words and press **B I U S** or the colour button (Ctrl B / I / U). It is stored as light markup: `**bold**`, `*italic*`, `__underline__`, `~~strike~~`, `{#ff3366|colour}`.
- **Speech bubbles** (oval, rounded, thought cloud, shout, whisper, caption box) with a tail whose tip you drag, from Comix Assembly.
- **Timing:** any text can show for the whole clip or from–to (bars on the timeline: drag to move, edges to stretch, double-click for the whole clip).
- **Subtitles:** press **S** at the playhead, type the line, **Enter** for the next one. Import `.srt` / `.vtt`, save `.srt`, one style for all, drag them on the picture to move them.

## Export

| Source | Formats |
|---|---|
| Video | **GIF** (default), MP4, WebM |
| GIF | **GIF** (keeps its own timing, or a new frame rate), MP4, WebM |
| Image | PNG, JPEG, WebP |

- **GIF presets** from Clip Captioner: Chat GIF (480 px, 12 fps), Small (320 px, 10 fps), Smooth (480 px, 20 fps), Original size (15 fps). Width and frame rate can be set freely; pictures are never enlarged.
- **Colours:** Smooth dither (one palette, error diffusion — the default), Palette per frame, Pattern dither (Bayer), No dither; up to 255 colours. Pixels that didn't change between frames are stored as transparent, which keeps captioned GIFs small. Loop forever, once, or n times.
- **Gifski** (desktop, if installed): slower, best-looking GIFs.
- **Video:** H.264 MP4 or VP9 WebM where the device can encode it, with the sound kept (Opus) or dropped, and an optional `.srt` file next to it.
- **Name:** `{name}` is the source's name, `{date}` and `{time}` are now; an existing file is never overwritten.
- The result card shows the file, its size and frame count. The source is marked as used.

## Keyboard

| Key | |
|---|---|
| Space | Play / pause |
| I / O | Clip start / end at the playhead |
| ← → | One frame (Shift: one second) |
| C | Crop mode |
| T / B | Add text / speech bubble |
| S | Subtitle at the playhead |
| Ctrl B / I / U | Bold / italic / underline selected words |
| Del | Delete the selected text |
| Ctrl D | Duplicate |
| Ctrl Z / Ctrl Shift Z | Undo / redo |
| Ctrl E | Export |
| Wheel / pinch, right or middle drag | Zoom, pan |
