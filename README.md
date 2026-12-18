# Briefcast

**Local-first, open-source desktop studio for screen recording, video editing, visual presentations, thumbnails, and companion documents — all in one window.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/oyewodayo/screencast?label=Latest%20Release)](https://github.com/oyewodayo/screencast/releases/latest)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#platform-support)
[![Docs](https://img.shields.io/badge/Docs-withbriefs.com-brightgreen)](https://withbriefs.com/briefcast/docs)

**[Download Latest Release](https://github.com/oyewodayo/screencast/releases/latest)** · **[Website](https://withbriefs.com/briefcast)** · **[User Guide](https://withbriefs.com/briefcast/docs)** · **[Release Notes](release-notes/v0.2.1.md)** · **[Privacy](docs/privacy.md)**

![Briefcast home screen](docs/images/home.png)

---

## Why Briefcast?

Briefcast gives creators, educators, and developers a fast, offline-capable alternative to stitching together paid cloud tools — **zero subscriptions, zero watermarks, zero mandatory accounts**.

- **OS-Level Live Privacy Shield (Windows):** Automatically blurs WhatsApp chats, passwords, API keys, card numbers, and custom sensitive terms live on screen using local WinRT OCR and Windows Composition backdrop blur.
- **Per-App Audio Capture (Windows 10/11):** Native WASAPI Process Loopback captures **only the window or app you pick** — excluding Slack pings, Discord alerts, Spotify, and OS chimes with no virtual audio cables.
- **Pro Local Video Studio:** Non-destructive multi-clip timeline, **1-Click Studio Polish**, **Auto-Zoom on clicks**, **Smart Cut & Trim Silence**, **Scenes Pro** (60fps motion graphics, LaTeX, and live graphs), **Make it a Short** (9:16), offline **Whisper captions & transcript editing**, offline **Kokoro-82M AI Voice**, and real-time audio cleanup/mixing with preview-to-export parity.
- **Unified One-QR Phone Companion:** Scan a single QR code (zero phone app install, trusted LAN HTTPS) to unlock **Phone Camera**, **Wi-Fi File Transfer**, and a **Live Slide Presenter** with gyroscope Air-Pointer, Spotlight, and Pen ink.
- **Global Brand Kit Across Every Surface:** Configure your logo, color palette, typography, and caption look once in Settings and apply it across **Video Editor**, **Whiteboard**, **Design Studio**, and **Docs**.
- **Built for Speed & Ownership:** Built with [Tauri v2](https://v2.tauri.app/) (Rust), [React](https://react.dev/) + TypeScript, and bundled [FFmpeg](https://ffmpeg.org/). Everything lives as standard local files in your Briefcast folder.

![Briefcast video editor](docs/images/video-editor.png)

---

## Download & Install

Grab the latest installer from **[withbriefs.com/briefcast](https://withbriefs.com/briefcast)** or **[GitHub Releases](https://github.com/oyewodayo/screencast/releases/latest)**:

- **Windows 10/11 (64-bit):** Download `*_x64-setup.exe` (or `.msi`). Everything needed for recording, editing, captions, audio cleanup, and HEIC photos is bundled. *(While code signing is pending, if Windows SmartScreen warns about an unrecognized app, click **More info → Run anyway**.)*
- **macOS 11+ (Apple Silicon & Intel):** Download the universal `.dmg` and drag **Briefcast** into **Applications**. FFmpeg and the speech engine are bundled. *(Not yet Apple-notarized: on first launch, open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr /Applications/Briefcast.app`.)*
- **Linux (64-bit):** Download `.AppImage`, `.deb`, or `.rpm`. Uses your system FFmpeg (`>= 5.1`) and bundles the speech engine.

Briefcast checks for updates on launch using cryptographically signed update manifests (`minisign`) and only installs when you click **Install and restart**.

---

## What's Inside

Full feature documentation lives in **[docs/](docs/README.md)** and at **[withbriefs.com/briefcast/docs](https://withbriefs.com/briefcast/docs)**.

### 1. Recording, Screen Annotation & Privacy Shield
*Guide: [Recording](docs/recording.md) · [Phone Camera](docs/phone-camera.md) · [Screenshots](docs/screenshots.md) · [Live Display & Privacy Shield](docs/live-display-and-annotation.md)*

- **Flexible capture modes:** Screen, webcam, and microphone in any combination (`sva`, `sv`, `sa`, `va`, `s`, `v`, `a`), plus area/window/fullscreen screenshots (`c`).
- **4-way source picker:** Full desktop, single monitor, isolated window (`gfxcapture`), or **Custom Area / Region** (drag across monitors with aspect-ratio locks `16:9 / 9:16 / 1:1 / 4:3`, live pixel readout, and a capture-excluded live boundary frame on Windows).
- **Studio-grade audio:** QPC-synchronized split WASAPI mic + system audio, **Per-App Audio Isolation** (Windows 10/11), optional **separate non-destructive mic & system audio stems**, live mic mute toggle (`Alt+Shift+U`), real-time level meter, and silent-mic warning.
- **Presenter ergonomics:** Capture-excluded floating recording pill (with optional auto-hide), **Discard & Instant Retake**, **Live Chapter / Flub Markers (`Alt+Shift+M`)**, **automatic crash recovery (`.session.json`)**, system-wide screen annotation (`Ctrl+Shift+D`: Pen, Marker, Neon, Laser, Blur boxes), **Cross-Platform Screen & Image Copy Text OCR v2 (`Alt+Shift+T`)** with live grammar/spelling fixes, and customizable global hotkeys (`Settings → Help & Shortcuts`).
- **Zero-install Phone Companion:** One QR code unlocks wireless **Phone Camera**, **P2P File Transfer**, and **Live Slide Presenter** (Touchpad, gyroscope Air-Pointer, Spotlight, and Pen ink).

### 2. Non-Destructive Video Editor, Scenes Pro & AI Audio
*Guide: [Video Editor](docs/video-editor.md) · [Scenes Pro](docs/video-scenes.md) · [Layers & Effects](docs/video-layers.md) · [Sound & AI Voice](docs/video-sound.md) · [Export & Share](docs/video-export.md)*

- **Multi-clip timeline:** Scrubbable filmstrip, Razor tool, `Shift+Drag` marquee selection, multi-clip reordering, Magnet Snap, Sync-Lock ripple editing, track visibility/lock, named **Edit Snapshots**, and batch right-click actions.
- **Fast creator polish:** **1-Click Studio Polish** (frames, backdrops, Brand Kit logo, Auto-Zoom on clicks, Trim Silence), **Smart Cut** (freeze/scene-cut detection), **Make it a Short** (9:16 auto-reframe + *"Open as project"*), and **From Photos** slideshows.
- **Scenes Pro:** 60fps inline motion-graphics engine with morphing shapes, animated KaTeX equations, live calculus/data graphs, virtual cameras, and starter templates.
- **Layers & visual FX:** Text/image/PiP/B-roll tracks, blur regions, chroma key, AI background removal, masks, motion tracking, Find & Hide, color grades/LUTs, Ken Burns motion, pitch-preserving speed (`0.25×–4×`), and transitions.
- **Offline speech & sound:** Local **whisper.cpp** auto-captions + transcript editing + one-click **Proofread** + filler removal, offline **Kokoro-82M AI Voice** with custom **Pronunciation Dictionary**, voiceover recording, live/export-matched audio mixer (EQ, compressor, RNNoise/spectral cleanup, auto-ducking, beat detection), and royalty-free music library.
- **Direct sharing & Compatibility Doctor:** Background export queue with BT.709/BT.601 color parity, one-click **Fix for Sharing** compatibility diagnosis & conversion for WhatsApp/X/Instagram/Telegram/Discord, plus direct upload to **YouTube** (with auto-chapters and `.srt` captions), **Google Drive**, **Briefs**, or OS share/clipboard.

### 3. Whiteboard & Live Presentations
*Guide: [Whiteboard](docs/whiteboard.md)*

- Infinite multi-page canvas combining **diagrams, charts, formula grapher, KaTeX equations, scientific shapes, and Mind Maps** (legacy Mindmap projects migrate seamlessly into Whiteboard).
- **Slides & Presentation Recording:** Import PowerPoint (`.pptx` and legacy `.ppt`), PDF, or Google Slides decks; present smoothly in fullscreen with auto-slideshow settings, **Phone Air-Pointer / Spotlight / Pen** control, and **clean-feed GPU Presentation Recording** that auto-generates video chapters.
- Export to **PNG, SVG, PDF, or PPTX**, with Trash recovery and Brand Kit slide theming.

### 4. Design Studio
*Guide: [Design Studio](docs/board.md)*

- Fast companion canvas for **YouTube thumbnails, tutorial covers, social cards, and photo layouts**, with starter templates, 40+ bundled offline fonts, AI background removal cutouts, photo masks, filters, blend modes, `Ctrl+V` clipboard paste, Brand Kit styling, and *"Open frame in Design"* straight from the Video Editor.

### 5. Docs & PDF Annotator
*Guide: [Docs](docs/docs.md) · [Two-Column Papers](docs/two-column-papers.md) · [PDF Annotator](docs/pdf-annotator.md)*

- **Paginated word processor:** Real print-matched pages, templates (Research, Work, Personal, Two-Column Journal), `/` block menu, interactive **Code Blocks** (language picker + light/dark toggle), **Text Case** transforms, KaTeX equations, DOI/arXiv citations, headers/footers, watermarks, letterheads, comments, 20-step version history, full-text SQLite FTS5 search, **Video-to-Doc** conversion, and offline Whisper **Voice Typing**.
- **Offline Proofreader (Harper):** Instant local grammar, spelling, punctuation, and style checking (`harper-core`) across Docs, Copy Text (OCR), Design Studio, Whiteboard, and Video Captions — with 5 English dialects (US/UK/CA/AU/IN) and a shared Personal Dictionary.
- **Gapless Offline AI Read Aloud (Docs & PDF):** Continuous Kokoro-82M voice reading with inline voice/speed switching, live word/passage highlighting, smooth auto-scroll, visual 3D auto page-flip in PDFs, and Spacebar / hardware media-key control.
- **PDF Reader & Markup:** In-PDF full-text search (`Ctrl+F`), quick 5-color text highlighting (`H`), pen/notes/eraser with undo/redo, page thumbnails, outline sidebar, two-page book spreads, and flattened PDF export.
- **Cross-format import & export:** Open `.docx`, `.md`, `.txt`, and `.pdf` files; export to PDF, Word (`.docx`), HTML, Markdown, or plain text.

### 6. Library, Player & Global Command Palette
*Guide: [Library](docs/library.md) · [Player](docs/player.md) · [Keyboard Shortcuts](docs/keyboard-shortcuts.md) · [Settings](docs/settings.md)*

- Unified **Home screen** with pinned/recent creations, nested folders, batch format conversion (video/audio/image), compression, recoverable Trash, built-in media player with Study Notes / A–B loops / live noise cleanup, and app-wide **`Ctrl+K` Command Palette**.

---

## Platform Support

| Capability | Windows 10/11 (x64) | macOS 11+ (Universal) | Linux (x64) |
|---|:---:|:---:|:---:|
| Screen, window, region, webcam & mic recording | Full (DXGI / `gfxcapture`) | Beta (AVFoundation)* | X11 / XWayland |
| Per-App Audio Isolation | Native WASAPI Process Loopback | Via virtual loopback (e.g., BlackHole) | PulseAudio monitor |
| Live OS-Level Privacy Shield (OCR & WhatsApp blur) | Native | Post-record Blur / Find & Hide | Post-record Blur / Find & Hide |
| Video Editor, Scenes Pro, Shorts, Studio Polish, Brand Kit | Full | Full | Full |
| Offline Captions (Whisper), AI Voice & Read Aloud (Kokoro) | Full (bundled) | Full (bundled; Apple Silicon AI accel) | Full (bundled speech engine) |
| Phone Companion (One-QR Camera, Transfer, Slide Remote) | Wi-Fi + USB | Wi-Fi | Wi-Fi |
| Whiteboard, Design Studio, Docs & PDF Annotator | Full | Full | Full |
| Bundled FFmpeg in Installer | Yes (shared DLLs) | Yes (universal static) | Uses system FFmpeg (`>= 5.1`) |

*\*macOS installers are built in CI and have not yet completed a full native hardware/ScreenCaptureKit verification pass.*

---

## Privacy & Code Signing Policy

### Privacy
Briefcast is local-first: your recordings, edits, documents, whiteboards, designs, and annotations never leave your computer unless you explicitly share or upload them. Official release builds include optional **anonymous usage statistics and crash reports** (opt-out on first launch or anytime in **Settings → Privacy**; all local file paths and hostnames are scrubbed before anything is sent, and source builds compile telemetry out completely). See **[docs/privacy.md](docs/privacy.md)** for full details.

### Code Signing Policy
Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). *(Windows code signing via SignPath Foundation is currently pending application approval; official release binaries are built exclusively in public GitHub Actions CI from tagged commits.)*

See **[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)** for full details on signed artifacts, maintainer roles, MFA, build provenance, and verification steps.

---

## Building from Source (Developers)

### Prerequisites

All platforms:
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain)
- [Node.js](https://nodejs.org/) 22 and npm

Platform-specific:
- **Windows 10/11 (64-bit):** [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/) (Microsoft C++ Build Tools; WebView2 ships with Windows).
- **macOS:** Xcode Command Line Tools (`xcode-select --install`), then `brew install ffmpeg libheif`.
- **Linux (Debian/Ubuntu):**
  ```bash
  sudo apt install build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev \
    libgtk-3-dev libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev \
    libxdo-dev ffmpeg libheif-examples
  ```
  *(FFmpeg must be `>= 5.1`. On Ubuntu 24.04+ / Debian 13+, also install `libheif-plugin-libde265` for HEIC photos.)*

### Setup

```bash
git clone https://github.com/oyewodayo/screencast.git
cd screencast
npm install
```

#### Bundled Runtime Binaries
Runtime binaries under `src-tauri/binaries/` are gitignored:

- **Windows (fastest way):** Download `build-binaries-win-x64.zip` from the [`build-binaries-v4` release](https://github.com/oyewodayo/screencast/releases/tag/build-binaries-v4) and extract it into `src-tauri/` (populates `binaries/ffmpeg/` with streaming-ready shared FFmpeg DLLs, decoder-only `binaries/heif/`, and `binaries/whisper/`).
- **Windows (manual):**
  - `src-tauri/binaries/ffmpeg/` — `ffmpeg.exe`, `ffprobe.exe`, and shared DLLs (e.g., from [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) `full-shared`).
  - `src-tauri/binaries/heif/` — `heif-dec.exe`, `heif-thumbnailer.exe`, and their MinGW DLLs (from MSYS2 `mingw-w64-x86_64-libheif`).
  - `src-tauri/binaries/whisper/` — CPU Windows `whisper-cli.exe` + `whisper.dll` + `ggml*.dll` from [whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases).
- **macOS & Linux:** System `ffmpeg` and `libheif` are used in dev. For offline captions and voice typing, build `whisper-cli` via `bash scripts/build-whisper-engine.sh src-tauri/binaries/whisper` (or install `brew install whisper-cpp` on macOS).
- **RNNoise model:** Already committed in `src-tauri/models/rnnoise/bd.rnnn` — nothing to download.
- **First-run AI models:** The Whisper speech model (`ggml-base.bin`), Kokoro-82M TTS model, and ONNX Runtime download automatically on first use with SHA-256 verification.

### Run, Test & Build

```bash
# Start Vite dev server + Tauri desktop app with hot reload
npm run tauri dev

# Frontend typecheck & Vitest suite
npx tsc --noEmit
npm run test

# Rust backend tests
cargo test --manifest-path src-tauri/Cargo.toml

# Frontend production bundle only
npm run build

# Full release installer under src-tauri/target/release/bundle/
npm run tauri build
```

**Publishing a release:** Bump `version` in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, add user-facing notes in `release-notes/vX.Y.Z.md`, and push the tag `vX.Y.Z`. GitHub Actions (`.github/workflows/release.yml`) runs typechecks and tests, builds Windows, Linux, and universal macOS installers, and creates a draft GitHub Release with signed updater metadata.

---

## Project Layout

```text
screencast/
├── src/                               # React 19 + TypeScript frontend
│   ├── pages/Dashboard.tsx            # App shell, workspace routing, library & overlay coordination
│   ├── components/
│   │   ├── docker/                    # Recording bar, File Tools, Video Timeline, Studio Polish, Smart Cut, Snapshots
│   │   ├── video/                     # Video Editor home, overlay layers, AI Voice, Share panel, Scenes/Stage layer
│   │   ├── shorts/                    # "Make it a Short" (9:16 reframe & project creation)
│   │   ├── whiteboard/                # Infinite canvas, Mind Maps, PPTX/PDF slides, presentation & remote controls
│   │   ├── board/                     # Design Studio (templates, typography, AI cutouts, export)
│   │   ├── docs/                      # Paginated Docs editor, rulers, equations, Read Aloud, dictation, share
│   │   ├── pdf/                       # PDF viewer, search, highlighting, Read Aloud, page flip, thumbnails
│   │   ├── Modals/                    # Settings (Brand Kit, Hotkeys, Recording, TTS, Privacy), Completion modal
│   │   └── GlobalCommandPalette.tsx   # App-wide Ctrl+K quick jump
│   ├── handlers/                      # Pure-function video, whiteboard, slide-import, PDF, and Design Studio handlers
│   ├── hooks/                         # Stores & controllers (recording, video edits, whiteboard, docs, design, audio)
│   └── utils/                         # Stage/Scenes Pro engine, captions, Brand Kit, templates, export pipeline, telemetry
├── src-tauri/                         # Rust + Tauri v2 backend
│   ├── src/
│   │   ├── commands/                  # Recording (win/macos/linux), conversion/export, window capture, snip, TTS, AI FX
│   │   └── services/                  # WASAPI per-app loopback, screen_blur (OCR Privacy Shield), phone_camera,
│   │                                  # phone_transfer, lan_tls, audio_fx, docs + FTS5 search, whiteboards, boards,
│   │                                  # google_share, share, shortcuts, telemetry, responsiveness, whisper_model
│   ├── models/rnnoise/                # Bundled RNNoise voice-isolation model
│   └── tauri*.conf.json               # Tauri app, CSP, updater, and Windows bundle configs
├── server/lan-certs/                  # Optional LAN TLS certificate & PWA helper for trusted Wi-Fi phone pairing
├── docs/                              # User documentation & screenshots
├── release-notes/                     # Per-version release notes rendered in GitHub Releases & website
└── .github/workflows/                 # CI & multi-OS release pipeline
```

## Runtime Data Locations

- **Library & creations:** `%USERPROFILE%\Videos\Briefcast\` on Windows (`~/Movies/Briefcast/` on macOS, `~/Videos/Briefcast/` on Linux) — configurable in **Settings → Storage**. Contains recordings, `.edits.json` sidecars, `.chapters.json`, `Docs/`, `Whiteboards/`, `Boards/` (Design Studio), and recoverable `.trash/` folders.
- **Downloaded local AI models & logs:** OS app data directory (e.g., `%LOCALAPPDATA%\com.withbriefs.briefcast\` on Windows) for Whisper, Kokoro TTS, ONNX Runtime, `app.log`, and `panic.log`.

---

## Troubleshooting

- **"Failed to resolve ffmpeg / heif-dec / whisper-cli" (dev builds):** Runtime binaries under `src-tauri/binaries/` are gitignored. On Windows, extract `build-binaries-win-x64.zip` from `build-binaries-v3` into `src-tauri/`; on macOS/Linux, ensure `ffmpeg >= 5.1` is installed and run `scripts/build-whisper-engine.sh`.
- **Global hotkey conflicts:** Rebind any shortcut live without restarting in **Settings → Help & Shortcuts**.
- **No audio/video devices listed on Windows:** Ensure microphone/camera desktop app access is enabled in Windows **Settings → Privacy & security**, then refresh devices in Screen Options.
- **Blank window in `npm run tauri dev`:** Confirm Vite is running on port `1420` (see `vite.config.ts`).

For end-user troubleshooting, see [docs/troubleshooting.md](docs/troubleshooting.md).

---

## License

MIT — see [LICENSE](LICENSE).
