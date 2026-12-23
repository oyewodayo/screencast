// Imports a folder of real commercial-safe audio files (CC0 / PDM / CC-BY / Owned MP3, WAV,
// M4A, OGG, FLAC) into Briefcast's music-library sources format, registers the pack in
// music-library/sources.json, and optionally runs build-catalog.mjs to produce normalized AAC
// tracks, 30s previews, waveforms, highlight timestamps, SHA-256 hashes, and catalog.json.
//
// Usage:
//   node scripts/music-library/import-pack.mjs <input-dir> [options]
//
// Options:
//   --kind music|sfx          Track kind (default: music)
//   --license NAME            CC0-1.0 | PDM-1.0 | CC-BY-3.0 | CC-BY-4.0 | Owned (default: CC0-1.0)
//   --artist "Name"           Artist / Pack creator name (default: folder name)
//   --attribution "Credit"    Required for CC-BY-3.0 / CC-BY-4.0
//   --source-url "https://…"  Origin page for licence provenance
//   --genre "Electronic"      Optional genre label
//   --moods "upbeat,modern"   Comma-separated moods
//   --tags "promo,launch"     Comma-separated search tags
//   --energy 1..5             Energy level (default: 3 for music)
//   --pack-name slug          Output pack filename under music-library/packs/<slug>.json
//   --build                   Immediately run build-catalog.mjs after writing the pack

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./ffmpeg.mjs";

const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus"]);
const ALLOWED_LICENSES = new Set(["CC0-1.0", "PDM-1.0", "CC-BY-3.0", "CC-BY-4.0", "Owned"]);

function getFlag(name, fallback = undefined) {
  const idx = process.argv.indexOf(name);
  return idx > 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith("--")
    ? process.argv[idx + 1]
    : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

function slugify(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56) || "track";
}

function titleCaseFromFile(fileName) {
  const stem = path.basename(fileName, path.extname(fileName));
  const cleaned = stem
    .replace(/^\d+[\s._-]+/, "")
    .replace(/\b\d{2,3}\s*bpm\b/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return stem;
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function detectBpmFromFile(fileName) {
  const match = fileName.match(/\b(\d{2,3})\s*bpm\b/i);
  if (!match) return undefined;
  const bpm = parseInt(match[1], 10);
  return bpm >= 60 && bpm <= 200 ? bpm : undefined;
}

function walkAudioFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkAudioFiles(full));
    } else if (entry.isFile() && AUDIO_EXTS.has(path.extname(entry.name).toLowerCase())) {
      results.push(full);
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

const inputArg = process.argv[2];
if (!inputArg || inputArg.startsWith("--") || hasFlag("--help") || hasFlag("-h")) {
  console.log(`
Briefcast Real-Audio Pack Importer

Usage:
  node scripts/music-library/import-pack.mjs <audio-folder> [options]

Example (FreePD CC0 pack):
  node scripts/music-library/import-pack.mjs ./downloads/freepd-upbeat \\
    --kind music --license CC0-1.0 --artist "Kevin MacLeod / FreePD" \\
    --source-url "https://freepd.com/" --genre "Upbeat" --moods "bright,energetic" --build

Example (Kenney CC0 UI SFX pack):
  node scripts/music-library/import-pack.mjs ./downloads/kenney-ui-audio \\
    --kind sfx --license CC0-1.0 --artist "Kenney" \\
    --source-url "https://kenney.nl/assets/ui-audio" --tags "ui,click,whoosh" --build
`);
  process.exit(0);
}

const inputDir = path.resolve(inputArg);
if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
  fail(`Input directory not found: ${inputDir}`);
}

const kind = getFlag("--kind", "music");
if (kind !== "music" && kind !== "sfx") {
  fail(`--kind must be "music" or "sfx" (got "${kind}")`);
}

const licenseName = getFlag("--license", "CC0-1.0");
if (!ALLOWED_LICENSES.has(licenseName)) {
  fail(`--license must be one of: ${[...ALLOWED_LICENSES].join(", ")}`);
}

const attribution = getFlag("--attribution");
if ((licenseName === "CC-BY-3.0" || licenseName === "CC-BY-4.0") && !attribution) {
  fail(`${licenseName} requires --attribution "Artist Name - CC BY"`);
}

const folderSlug = slugify(path.basename(inputDir));
const packSlug = slugify(getFlag("--pack-name", `${folderSlug}-${kind}`));
const artist = getFlag("--artist", titleCaseFromFile(path.basename(inputDir)));
const sourceUrl = getFlag("--source-url");
const genre = getFlag("--genre");
const moods = (getFlag("--moods", "") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const tags = (getFlag("--tags", "") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const energyRaw = getFlag("--energy");
const energy = energyRaw ? Math.max(1, Math.min(5, parseInt(energyRaw, 10) || 3)) : kind === "music" ? 3 : undefined;

const files = walkAudioFiles(inputDir);
if (files.length === 0) {
  fail(`No audio files (${[...AUDIO_EXTS].join(", ")}) found in ${inputDir}`);
}

const libraryRoot = path.join(REPO_ROOT, "music-library");
const packsDir = path.join(libraryRoot, "packs");
const packJsonPath = path.join(packsDir, `${packSlug}.json`);
fs.mkdirSync(packsDir, { recursive: true });

const usedIds = new Set();
const tracks = files.map((absFile) => {
  const baseSlug = slugify(`${packSlug}-${path.basename(absFile, path.extname(absFile))}`);
  let id = baseSlug;
  let n = 2;
  while (usedIds.has(id)) {
    id = `${baseSlug.slice(0, 58)}-${n++}`;
  }
  usedIds.add(id);

  const relFile = path.relative(packsDir, absFile).replace(/\\/g, "/");
  const bpm = detectBpmFromFile(path.basename(absFile));

  return {
    id,
    title: titleCaseFromFile(path.basename(absFile)),
    artist,
    kind,
    file: relFile,
    ...(genre ? { genre } : {}),
    ...(moods.length > 0 ? { moods } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(energy ? { energy } : {}),
    ...(bpm ? { bpm, firstBeat: 0 } : {}),
    license: {
      name: licenseName,
      ...(attribution ? { attribution } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    },
  };
});

fs.writeFileSync(packJsonPath, `${JSON.stringify({ tracks }, null, 2)}\n`, "utf8");

// Register the pack in music-library/sources.json (without duplicating existing includes).
const sourcesJsonPath = path.join(libraryRoot, "sources.json");
let rootSources = { include: [], tracks: [] };
if (fs.existsSync(sourcesJsonPath)) {
  try {
    rootSources = JSON.parse(fs.readFileSync(sourcesJsonPath, "utf8"));
  } catch (err) {
    fail(`Could not parse ${sourcesJsonPath}: ${err.message}`);
  }
}
const includeRel = `packs/${packSlug}.json`;
rootSources.include = Array.isArray(rootSources.include) ? rootSources.include : [];
if (!rootSources.include.includes(includeRel)) {
  rootSources.include.push(includeRel);
}
fs.writeFileSync(sourcesJsonPath, `${JSON.stringify(rootSources, null, 2)}\n`, "utf8");

console.log(`✓ Imported ${tracks.length} ${kind} track(s) into ${path.relative(REPO_ROOT, packJsonPath)}`);
console.log(`✓ Registered "${includeRel}" in ${path.relative(REPO_ROOT, sourcesJsonPath)}`);

if (hasFlag("--build")) {
  console.log("\nBuilding normalized catalog via build-catalog.mjs…\n");
  const buildScript = path.join(REPO_ROOT, "scripts", "music-library", "build-catalog.mjs");
  const res = spawnSync(process.execPath, [buildScript, "--sources", sourcesJsonPath], {
    stdio: "inherit",
    cwd: REPO_ROOT,
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
  console.log("\nUpload music-library/dist/ (catalog.json, tracks/, previews/) to your Briefcast music bucket.");
} else {
  console.log("\nNext step: run `node scripts/music-library/build-catalog.mjs` to encode AAC tracks + catalog.json.");
}
