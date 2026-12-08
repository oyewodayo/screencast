# Packages exactly the files tauri.windows.conf.json's bundle.resources ships into
# build-binaries-win-x64.zip, for the release workflow (.github/workflows/release.yml) to fetch -
# binaries/ itself is gitignored.
#
# Usage (from the repo root):
#   # Package current src-tauri/binaries as-is:
#   powershell -File scripts/package-build-binaries.ps1
#
#   # Lean build-binaries-v3: fetch BtbN win64-gpl-shared FFmpeg DLLs (drops installer ~125 MB -> ~75-85 MB),
#   # verify ffmpeg/ffprobe + libx264/aac, enable "binaries/ffmpeg/*.dll" in tauri.windows.conf.json, and zip:
#   powershell -File scripts/package-build-binaries.ps1 -FetchSharedFfmpeg
#
#   # Or install from an already-downloaded BtbN win64-gpl-shared zip:
#   powershell -File scripts/package-build-binaries.ps1 -SharedFfmpegZip "C:\path\to\ffmpeg-win64-gpl-shared.zip"
#
# Then upload build-binaries-win-x64.zip to a new GitHub Release tag (e.g. build-binaries-v3)
# and update BINARIES_URL and BINARIES_SHA256 in .github/workflows/release.yml together.

param(
  [switch]$FetchSharedFfmpeg,
  [string]$SharedFfmpegUrl = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip",
  [string]$SharedFfmpegZip = ""
)

$ErrorActionPreference = "Stop"
$src = "src-tauri/binaries"
$stage = Join-Path $env:TEMP "briefcast-build-binaries"
$zip = "build-binaries-win-x64.zip"
$winConfPath = "src-tauri/tauri.windows.conf.json"

if ($FetchSharedFfmpeg -or $SharedFfmpegZip) {
  $dlStage = Join-Path $env:TEMP "briefcast-ffmpeg-shared"
  if (Test-Path $dlStage) { Remove-Item -Recurse -Force $dlStage }
  New-Item -ItemType Directory -Force $dlStage | Out-Null

  $archivePath = $SharedFfmpegZip
  if (-not $archivePath) {
    $archivePath = Join-Path $dlStage "ffmpeg-shared.zip"
    Write-Host "Downloading BtbN win64-gpl-shared FFmpeg..."
    & curl.exe --location --fail --show-error --retry 3 --output $archivePath $SharedFfmpegUrl
    if ($LASTEXITCODE -ne 0) { throw "Failed to download shared FFmpeg from $SharedFfmpegUrl" }
  }

  $extractDir = Join-Path $dlStage "extracted"
  Expand-Archive -Path $archivePath -DestinationPath $extractDir -Force
  $binDir = Get-ChildItem -Path $extractDir -Recurse -Directory -Filter "bin" | Select-Object -First 1
  if (-not $binDir) { throw "Could not locate bin/ inside $archivePath" }

  $dlls = Get-ChildItem -Path $binDir.FullName -Filter "*.dll"
  if (-not $dlls -or $dlls.Count -eq 0) {
    throw "Expected shared FFmpeg DLLs (*.dll) in $($binDir.FullName), found none (did you pass a static build?)"
  }

  $ffmpegDest = "$src/ffmpeg"
  New-Item -ItemType Directory -Force $ffmpegDest | Out-Null
  # Remove old static executables, ffplay.exe (unused), and stale DLLs before installing shared build.
  Get-ChildItem -Path $ffmpegDest -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -in ".exe", ".dll" } |
    Remove-Item -Force

  Copy-Item (Join-Path $binDir.FullName "ffmpeg.exe"), (Join-Path $binDir.FullName "ffprobe.exe") $ffmpegDest
  Copy-Item $dlls.FullName $ffmpegDest

  # Smoke-test both binaries and verify required encoders (mirrors services/ffmpeg_check.rs).
  # Capture full output before indexing - piping directly into `Select-Object -First 1` in
  # Windows PowerShell 5.1 stops the upstream native process early and leaves $LASTEXITCODE non-zero.
  $verOut = & "$ffmpegDest/ffmpeg.exe" -version 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Shared ffmpeg.exe failed to run (exit $LASTEXITCODE; missing DLL?)" }
  $verLine = ($verOut | Select-Object -First 1)
  $null = & "$ffmpegDest/ffprobe.exe" -version 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Shared ffprobe.exe failed to run (exit $LASTEXITCODE; missing DLL?)" }
  $encoders = (& "$ffmpegDest/ffmpeg.exe" -hide_banner -encoders 2>&1) -join "`n"
  if ($LASTEXITCODE -ne 0) { throw "Shared ffmpeg.exe -encoders failed (exit $LASTEXITCODE)" }
  foreach ($req in @("libx264", "aac")) {
    if ($encoders -notmatch "\b$req\b") { throw "Shared FFmpeg is missing required encoder '$req'" }
  }
  Write-Host "Verified shared FFmpeg: $verLine ($($dlls.Count) DLLs)"

  # Ensure src-tauri/tauri.windows.conf.json includes "binaries/ffmpeg/*.dll".
  # Write UTF-8 without BOM so tauri-build / serde_json always parses it cleanly.
  $winConf = Get-Content -Raw $winConfPath | ConvertFrom-Json
  if ($winConf.bundle.resources -notcontains "binaries/ffmpeg/*.dll") {
    $resources = [System.Collections.ArrayList]@($winConf.bundle.resources)
    $insertAt = $resources.IndexOf("binaries/ffmpeg/ffprobe.exe")
    if ($insertAt -ge 0) { $resources.Insert($insertAt + 1, "binaries/ffmpeg/*.dll") }
    else { [void]$resources.Add("binaries/ffmpeg/*.dll") }
    $winConf.bundle.resources = @($resources)
    $jsonOut = ($winConf | ConvertTo-Json -Depth 10) + "`n"
    [System.IO.File]::WriteAllText((Resolve-Path $winConfPath).Path, $jsonOut, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Updated $winConfPath to bundle binaries/ffmpeg/*.dll"
  }

  Remove-Item -Recurse -Force $dlStage
}

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force "$stage/binaries/ffmpeg", "$stage/binaries/whisper" | Out-Null

# Keep in step with tauri.windows.conf.json's resources list (models/rnnoise is committed in git).
# Supports both static FFmpeg builds and smaller shared-DLL builds (BtbN win64-gpl-shared).
Copy-Item "$src/ffmpeg/ffmpeg.exe", "$src/ffmpeg/ffprobe.exe" "$stage/binaries/ffmpeg/"
$ffmpegDlls = Get-ChildItem -Path "$src/ffmpeg" -Filter "*.dll" -ErrorAction SilentlyContinue
if ($ffmpegDlls) {
  Copy-Item $ffmpegDlls.FullName "$stage/binaries/ffmpeg/"
}
Copy-Item -Recurse "$src/heif" "$stage/binaries/"
Copy-Item "$src/whisper/*.exe", "$src/whisper/*.dll" "$stage/binaries/whisper/"

$ffmpegBytes = (Get-ChildItem -Path "$stage/binaries/ffmpeg" -File | Measure-Object -Property Length -Sum).Sum
$heifBytes = (Get-ChildItem -Path "$stage/binaries/heif" -Recurse -File | Measure-Object -Property Length -Sum).Sum
$whisperBytes = (Get-ChildItem -Path "$stage/binaries/whisper" -File | Measure-Object -Property Length -Sum).Sum

if (Test-Path $zip) { Remove-Item $zip }
# tar.exe (built into Windows 10+) rather than Compress-Archive: Windows PowerShell's
# Compress-Archive stores paths with backslashes, which standard unzip tools reject.
# Full path so a Git-for-Windows GNU tar on PATH (which can't write zips) is never picked up.
& "$env:SystemRoot\System32\tar.exe" -a -c -f $zip -C $stage binaries
if ($LASTEXITCODE -ne 0) { throw "tar failed with exit code $LASTEXITCODE" }
Remove-Item -Recurse -Force $stage

$zipBytes = (Get-Item $zip).Length
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
Write-Host ""
Write-Host ("Staged sizes  ffmpeg: {0:N1} MB | heif: {1:N1} MB | whisper: {2:N1} MB" -f ($ffmpegBytes / 1MB), ($heifBytes / 1MB), ($whisperBytes / 1MB))
Write-Host ("Archive size  {0}: {1:N1} MB" -f $zip, ($zipBytes / 1MB))
Write-Host "SHA-256       $hash"
Write-Host ""
Write-Host "For .github/workflows/release.yml:"
Write-Host "  BINARIES_URL: https://github.com/oyewodayo/screencast/releases/download/build-binaries-v3/$zip"
Write-Host "  BINARIES_SHA256: $hash"
