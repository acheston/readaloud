# ReadAloud

A Chrome/Edge extension that reads the current page — or just your selection —
out loud with a natural voice. **Free, private, and offline:** it uses the
browser's built-in speech engine (the Web Speech API), so there are no accounts,
no API keys, and nothing is sent to any server.

<p align="center">
  <img src="icons/icon128.png" width="96" alt="ReadAloud icon" />
</p>

## Features

- 🔊 **Read the whole page or a selection** — smart content extraction skips
  nav, headers, footers, and ads and reads the main article text.
- ▶️ **Read from any paragraph** — hover a paragraph and a small play button
  appears at its start; click it to begin reading from there.
- ✨ **Live highlighting** — the sentence being spoken is highlighted (via the
  non-destructive CSS Custom Highlight API) and the page auto-scrolls to follow.
- 🎛️ **Full control** — voice, speed, pitch, and volume, remembered across pages.
- ⌨️ **Keyboard shortcuts** — `Ctrl/⌘+Shift+Y` play/pause, plus a right-click
  menu for "Read selection aloud".
- 🆓 **No cost, no cloud** — uses whatever voices your OS provides. Windows 11
  and macOS ship excellent natural voices out of the box.

## Install (developer / unpacked)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder.
4. Pin the ReadAloud icon and open any article. Click **Read**.

> Already-open tabs from before installing need one refresh (the extension
> injects itself on demand, but a reload is the reliable path).

## Getting better voices

Voice quality comes from your operating system, not the extension:

- **Windows 11:** Settings → Time & language → Speech → *Manage voices* → add
  "Natural" voices (e.g. *Microsoft Aria/Guy Natural*).
- **macOS:** System Settings → Accessibility → Spoken Content → *System voice* →
  *Manage Voices* → download an *Enhanced/Premium* voice.
- **Chrome** may also expose Google's online voices (marked `· online`).

Pick your favorite in the popup or on the Settings page (Preview button included).

## How it works

| Piece | Role |
| --- | --- |
| `manifest.json` | MV3 manifest, permissions, commands |
| `content.js` | Extracts readable text, splits it into sentences (`Intl.Segmenter`), speaks each via `speechSynthesis`, highlights + scrolls |
| `content.css` | Style for the `::highlight(readaloud-current)` sentence highlight |
| `background.js` | Context menus, keyboard commands, on-demand content-script injection |
| `popup/` | Play/pause/stop, page-vs-selection, voice & slider controls, live progress |
| `options/` | Default settings + voice preview |
| `tools/make_icons.py` | Regenerates the PNG icons (pure Python, no deps) |

Speech is chained one sentence at a time (via each utterance's `onend`), which
keeps the highlight in sync and avoids Chrome's long-utterance cutoff bug.

### Adding a cloud voice later (e.g. ElevenLabs)

The speech logic lives behind a tiny start/pause/resume/stop surface in
`content.js`. A higher-quality cloud backend would:

1. Add an API key field in `options/`.
2. Send each sentence's text to the TTS API, get back audio, and play it with an
   `Audio`/`AudioContext` element.
3. Use the audio element's `timeupdate`/`ended` events in place of the
   `SpeechSynthesisUtterance` `onboundary`/`onend` events to drive highlighting.

Everything else — extraction, chunking, highlighting, scrolling, the UI — stays
the same.

## Privacy

No analytics, no network requests, no data collection. The only permissions used
are `storage` (to remember your voice/speed), `contextMenus`, `activeTab`, and
`scripting` (to inject into the current tab on demand).
