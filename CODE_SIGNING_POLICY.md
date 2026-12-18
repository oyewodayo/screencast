# Code Signing Policy

This policy describes how official **Briefcast** release binaries are built, verified, and signed.

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Status & Scope

- **Status:** Application submitted / pending approval with the SignPath Foundation open-source code signing program. Once active, official Windows release binaries will be signed through SignPath.
- **Signed artifacts (Windows releases):** Official Windows installers and application executables produced from tagged releases (`v*`) by this repository's public GitHub Actions release workflow (`.github/workflows/release.yml`), including:
  - `Briefcast_<version>_x64-setup.exe` (NSIS installer)
  - `Briefcast_<version>_x64_en-US.msi` (MSI installer)
  - `Briefcast.exe`
- **Not signed with the SignPath production certificate:** Pull request builds, local developer builds, unverified third-party forks, and macOS/Linux packages.
- **Auto-updater verification:** Official release update manifests (`latest.json`) are independently signed using Tauri's `minisign` public-key verification (public key committed in `src-tauri/tauri.conf.json`).

## Team Roles & Responsibilities

All team members holding repository or signing roles enforce **Multi-Factor Authentication (MFA)** on both GitHub and SignPath:

- **Committers & Reviewers:** `@oyewodayo` — authors code, maintains dependencies, and reviews all changes prior to merging into `main` and tagging releases.
- **Signing Approvers:** `@oyewodayo` — verifies release CI workflow runs and approves signing requests inside SignPath before public release publication.

## Build Provenance & Key Protection

- **Public CI builds only:** Official release binaries are built exclusively from tagged commits in the public GitHub repository (`oyewodayo/screencast`) via GitHub Actions (`.github/workflows/release.yml`), never compiled or signed on a local developer machine.
- **Pinned third-party binaries:** Bundled Windows runtime binaries (FFmpeg, libheif, whisper.cpp) are verified by SHA-256 checksum inside the release workflow before packaging.
- **Hardware key security:** Code-signing private keys are generated and stored exclusively inside SignPath Foundation's Hardware Security Module (HSM). No signing private keys are stored in this repository or on maintainer devices.
- **How users can verify signatures:** Once SignPath signing is active, Windows users can right-click the downloaded installer or `Briefcast.exe`, open **Properties → Digital Signatures**, and confirm **SignPath Foundation** is listed as the signer.

## Privacy & Network Behavior

Briefcast is a local-first desktop application: recordings, edits, captions, AI voices, documents, whiteboards, designs, and PDF annotations stay on the user's computer. Briefcast only makes external network connections for the following documented purposes (detailed in [docs/privacy.md](docs/privacy.md)):

1. **Optional anonymous telemetry & crash reporting (opt-out):** Official release builds include PostHog usage events and Sentry crash reports behind a single switch shown on first launch and accessible anytime in **Settings → Privacy**. Turning it off deletes the random install ID immediately. No file names, file paths, recordings, documents, or hostnames are ever sent; stack traces scrub all local paths. Source/dev builds compile telemetry out completely.
2. **Update checks:** On startup, Briefcast queries GitHub Releases (`latest.json`) to check for newer versions. Updates are installed only when the user clicks **Install and restart**.
3. **User-initiated features only:** On-demand local AI model/music downloads (Whisper speech model, Kokoro-82M TTS, ONNX Runtime, optional royalty-free music tracks), optional Google OAuth uploads to the user's own YouTube or Google Drive account, optional DOI/arXiv citation lookups in Docs, and optional trusted LAN HTTPS certificates (`withbriefs.com/briefcast-lan`) for local Wi-Fi phone pairing (media itself streams directly over the local Wi-Fi network).

For full details, see [docs/privacy.md](docs/privacy.md) and [withbriefs.com/privacy](https://withbriefs.com/privacy).
