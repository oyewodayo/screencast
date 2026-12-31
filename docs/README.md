# Briefcast documentation

Briefcast is a free, open-source desktop app for recording, editing and explaining your work. It records your screen, webcam and microphone, gives you a video editor with offline captions and local AI voices, and keeps docs, whiteboards (including mind maps), designs and annotated PDFs next to the recordings they explain. Everything stays on your computer.

## Start here

- **[Getting started](getting-started.md)**: install Briefcast, get around the window, and make your first recording.
- **[Keyboard shortcuts](keyboard-shortcuts.md)**: every shortcut in one place.

## Recording

- **[Recording your screen, camera and audio](recording.md)**: what to record, devices, webcam overlays and live camera backgrounds, system audio, countdown, pause and stop.
- **[Using your phone as a camera](phone-camera.md)**: pair a phone by scanning a QR code, nothing to install.
- **[Screenshots & Copy Text (OCR)](screenshots.md)**: capture an area, a window or a whole screen — or drag over anything on screen (`Alt+Shift+T`) to copy text locally with OCR v2 and live proofreading.
- **[Live Studio, annotation and privacy blur](live-display-and-annotation.md)**: switch cameras and shared screens live on a second display with offline Whisper captions, Pin-to-Stage quotes, Brand Kit lower-thirds, wireless phone director, on-screen annotation, and live Privacy Shield blur.

## Your files

- **[The library](library.md)**: folders, cross-platform **"Open with Briefcast"** file associations, instant live folder sync, importing, renaming, Move / Copy, Transfer to phone, **Merge PDFs**, Trash, file info, and batch format conversion.
- **[Watching and listening](player.md)**: the video and audio player, **hover scrub timestamps**, touchscreen scrubbing, captions, chapters, playback speed, Study Notes, Slide Snaps, A–B loops, and turning any video into a Briefcast Doc.

## Editing and creating

- **[Video editor](video-editor.md)**: 6-Page Pro Studio Workspace (**Media, Edit, Motion, Color, Audio, Deliver**), native 60 fps **`wgpu::Surface`** GPU preview & `cpal` audio engine (`briefcast-engine`), unified 60 fps **`SmoothPlayheadClock`** scrub/playhead lock, **edge-following playhead auto-scroll (`|→`)**, **multi-clip batch Duration / Speed / Transition / Cut Sound** controls, **Compact timeline view** (`Tools → Compact timeline view` with GPU thumbnails & waveforms), **AI Director** & **Local Loopback MCP Server**, **Cubic-Bezier keyframes & motion graph**, **Fast-Scrub 720p Proxy Mode**, Global Brand Kit & `.briefpreset` style macros, Compound Clips, 1-Click Studio Polish, automatic **`Session Start`** & named edit snapshots, `Ctrl+K` tool search, Shorts, zero-proxy photo-to-video montages, captions, edit by transcript, split screen, and highlight intros.
- **[Cinema color grading & relighting](video-color-grading.md)**: complete cinematographer handbook — **13 real-time 60 fps Subject-Split Relight Looks** (Golden Hour window gobos, One Lamp at Night, Dual Neon, Rim Lights, Halo-Free Bokeh, Selective Color Pop, GPU RVM AI Subject Matte, clip-locked `CLEAN`), **Wide-Gamut ACEScct CST & Serial/Parallel/Layer/Outside Nodes**, **Primary & Log Wheels**, **Print Film Stocks & Film Optics** (Kodak 2383/5219, Fuji 3513, CineStill 800T, Halation, Bloom, Animated Film Grain, Gate Weave), **RGB & 6 HSL Curves**, **HSL Qualifier & Spatial Power Windows**, **Still Gallery Wipe / Shot Match**, **33³ `.cube` LUT export**, and **Pro Scopes / False Color IRE / Zebras**.
- **[Scenes and motion graphics](video-scenes.md)**: comprehensive creator handbook for StageEngine Pro — declustered Beats/SFX/FX/Elements timeline with 60 fps drag-to-retime, `Show Elements` outliner, GPU directional motion blur, 5 Cinetic GPU beat transitions, Rack Focus, Light Spill, Active Typography (Inline Sentence, Split-Color Type), Cross-Scene Match-Cut, Passing-Images Burst, Visual Cubic-Bezier Speed Graph, Music Beat-Sync, Timeline Pace Heatmap, non-destructive right-click replace, morphing shapes, LaTeX equations, live graphs, virtual cameras, and Values.
- **[Layers, masks and effects](video-layers.md)**: B-roll and video tracks, green screen, background removal, masks and reveals, blend modes, adjustment layers, motion tracking, and Find & hide.
- **[Sound and music](video-sound.md)**: **4-Tab Fairlight Pro Audio Console** (**6-band interactive Parametric EQ + live 60 fps FFT spectrum**, **1-click Studio Voice Presets**, **Clip Gain dB**, **Compressor + live GR meter**, **Broadcast De-Esser**, **Studio Reverb (`Room / Studio / Plate / Hall`)**, **Mid-Side Stereo Width**, **live EBU R128 Master LUFS / True-Peak meters & brickwall limiter**), offline **AI Voice** (Kokoro-82M) with pronunciation dictionary, voiceover recording, the free music library, auto-ducking under speech, and cutting to the beat.
- **[Exporting and sharing](video-export.md)**: unified **`Deliver`** workspace (Format, Framing, Quality, Loudness, Destination, **Saved Custom Export Presets**, **Publish Pack** batch export, **Bit-Exact Unified GPU Export**, and **Pro 10-bit/12-bit Mastering Profiles** — Apple ProRes 422 HQ / 4444 Alpha, Avid DNxHR HQX, H.265 Main10, AV1 10-bit with NCLC color tags), NLE interchange (`.otio`, `.fcpxml`, `.edl`, `.aaf`), one-click **Fix for Sharing** compatibility repair, background export queue, chapters, and YouTube / Google Drive sharing.
- **[Image editor](image-editor.md)**: computational **Photo Restore & Light-Ray Removal** (`G`, Crystal Clear, Sun Glare, Dehaze/Highlights/Shadows/Clarity/Sharpen/Warmth, Hold to Compare), markup, blur/redact, crop, and one-click **Open in Design**.
- **[PDF reader, annotator & merger](pdf-annotator.md)**: **Smart Lossless PDF Merger** (combine library + external PDFs, drag-reorder, page ranges, 90° rotation, **Separate Pages / Uniform Portrait / Vertical Sheet / Side-by-Side** layouts), in-PDF full-text search (`Ctrl+F`), offline **AI Read Aloud** with 3D page flip, pen, 5-color highlighter, notes, images, and flattened annotated PDF export.
- **[Docs](docs.md)**: a page-based word processor with offline **Harper grammar & spell checking** (5 dialects + shared Personal Dictionary), interactive syntax-highlighted code blocks, text case transforms, templates, equations, citations, headers, footers and page numbers, company letterheads, signatures, watermarks, comments, version history, offline Read Aloud and voice typing. Opens Word, Markdown, text and PDF files, and emails, shares or sends documents to your phone in one step.
- **[Writing a two-column paper](two-column-papers.md)**: set a journal-style paper from a blank page, with typeset equations, ruled tables, captions and live references.
- **[Whiteboard](whiteboard.md)**: **12 world-class templates with realistic HiDPI thumbnails**, **full PowerPoint (`.pptx`) effects/transitions/animations import & `Animate` Studio**, diagrams, mind maps, **4-edge HiDPI rulers (`Shift+R`)**, **Smart Ink & Swipe Eraser (`E`)**, **1-Click `Animate as Video Scene →`**, charts, equations, SVG/PNG/PDF export, presentation recording, inline proofreading, and scientific shapes on an infinite canvas. *(Legacy standalone [Mindmap](mindmap.md) projects migrate seamlessly into Whiteboard.)*
- **[Design Studio](board.md)**: create thumbnails, social cards, and photo collages with **3D Relight Studio (`L`)**, **Pro Multi-Tile AI Cutout & Refine Mask (`M`)**, **Photo Restore & Light-Ray Eraser Brush (`G`)**, touchscreen & trackpad **pinch-to-zoom**, unclipped vector gizmos, 1-click **Fit to view / Fill canvas**, 40+ fonts, `Ctrl+V` clipboard paste, inline proofreading, frames, and typography.

## Reference

- **[Settings](settings.md)**: every option, section by section.
- **[Privacy](privacy.md)**: what stays on your computer, and the optional anonymous statistics.
- **[Troubleshooting](troubleshooting.md)**: fixes for the problems people run into most.

Briefcast runs on Windows 10 and 11 (64-bit), macOS 11+ (Apple Silicon & Intel), and 64-bit Linux. The source code is at [github.com/oyewodayo/screencast](https://github.com/oyewodayo/screencast).
