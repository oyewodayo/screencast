// components/docker/OpenverseAudioTab.tsx
//
// Live zero-API-key online audio search (Music & Sound Effects) powered by Openverse
// (https://api.openverse.org/v1/audio/) via Rust commands `openverse_search_audio` and
// `openverse_download_audio`. Every result is strictly commercial-use Creative Commons
// (CC0 / PDM / CC-BY), cached locally on disk for offline replay and FFmpeg export.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  IoAdd,
  IoCheckmark,
  IoClose,
  IoCloudDownloadOutline,
  IoCopyOutline,
  IoFolderOutline,
  IoGlobeOutline,
  IoPause,
  IoPlay,
  IoRefreshOutline,
  IoSearchOutline,
} from "react-icons/io5";
import { defaultPart, formatTrackTime, type MusicTrack } from "../../utils/musicLibrary";
import type { TrackBeats } from "./MusicLibraryPanel";

interface OpenverseAudioItem {
  id: string;
  title: string;
  artist: string;
  kind: "music" | "sfx";
  duration: number;
  audioUrl: string;
  filetype: string;
  source: string;
  licenseName: string;
  licenseUrl?: string | null;
  attribution?: string | null;
  sourceUrl?: string | null;
  tags: string[];
}

interface OpenverseSearchResult {
  total: number;
  page: number;
  pageCount: number;
  items: OpenverseAudioItem[];
}

interface OpenverseAudioTabProps {
  wantedLength: number;
  onPreviewStart: () => void;
  onAdd: (
    track: MusicTrack,
    path: string,
    part: { start: number; length: number },
    beats: TrackBeats | undefined
  ) => string;
  onLateBeats: (overlayId: string, beats: TrackBeats) => void;
}

const MUSIC_CHIPS = [
  "Lo-Fi Beat",
  "Upbeat Tech",
  "Electronic Groove",
  "Funk Loop",
  "Cinematic",
  "Chill Piano",
];

const SFX_CHIPS = [
  "Whoosh",
  "UI Pop",
  "Click",
  "Riser",
  "Bass Drop",
  "Camera Shutter",
  "Notification",
];

function tileStyle(id: string): React.CSSProperties {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return {
    background: `linear-gradient(135deg, hsl(${h} 58% 46%), hsl(${(h + 45) % 360} 62% 28%))`,
  };
}

function toMusicTrack(item: OpenverseAudioItem, durationSec: number): MusicTrack {
  return {
    id: `ov-${item.id}`,
    title: item.title,
    artist: item.artist,
    kind: item.kind === "sfx" ? "sfx" : "music",
    moods: item.tags.slice(0, 3),
    tags: item.tags,
    duration: Math.max(0.5, durationSec || item.duration || 10),
    peaks: [],
    file: { url: item.audioUrl, size: 0, sha256: "" },
    license: {
      name: item.licenseName,
      url: item.licenseUrl ?? undefined,
      attribution: item.attribution ?? undefined,
      sourceUrl: item.sourceUrl ?? undefined,
    },
  };
}

export const OpenverseAudioTab: React.FC<OpenverseAudioTabProps> = ({
  wantedLength,
  onPreviewStart,
  onAdd,
  onLateBeats,
}) => {
  const [kind, setKind] = useState<"music" | "sfx">("music");
  const [cc0Only, setCc0Only] = useState(true);
  const [query, setQuery] = useState("upbeat electronic");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OpenverseSearchResult | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Record<string, "timeline" | "bin">>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const localPathsRef = useRef<Map<string, string>>(new Map());
  const searchTokenRef = useRef(0);

  const runSearch = useCallback(
    async (opts: { q: string; nextKind: "music" | "sfx"; nextCc0: boolean; page?: number; append?: boolean }) => {
      const token = ++searchTokenRef.current;
      const page = opts.page ?? 1;
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const res = await invoke<OpenverseSearchResult>("openverse_search_audio", {
          query: opts.q,
          kind: opts.nextKind,
          cc0Only: opts.nextCc0,
          page,
        });
        if (token !== searchTokenRef.current) return;
        setResult((prev) =>
          opts.append && prev
            ? {
                ...res,
                items: [
                  ...prev.items,
                  ...res.items.filter((n) => !prev.items.some((e) => e.id === n.id)),
                ],
              }
            : res
        );
      } catch (err) {
        if (token !== searchTokenRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (token === searchTokenRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    []
  );

  // Initial search & re-search on kind/license switch.
  useEffect(() => {
    void runSearch({ q: query, nextKind: kind, nextCc0: cc0Only, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, cc0Only]);

  // Stop audio cleanly on unmount.
  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const ensureLocalFile = async (item: OpenverseAudioItem): Promise<string> => {
    const cached = localPathsRef.current.get(item.id);
    if (cached) return cached;
    const localPath = await invoke<string>("openverse_download_audio", {
      id: item.id,
      audioUrl: item.audioUrl,
      filetype: item.filetype,
    });
    localPathsRef.current.set(item.id, localPath);
    return localPath;
  };

  const handleTogglePreview = async (item: OpenverseAudioItem) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playingId === item.id) {
      audio.pause();
      setPlayingId(null);
      return;
    }
    audio.pause();
    setPlayingId(null);
    setBusyId(item.id);
    setError(null);
    try {
      const localPath = await ensureLocalFile(item);
      const src = convertFileSrc(localPath);
      if (audio.src !== src) audio.src = src;
      audio.currentTime = 0;
      onPreviewStart();
      await audio.play();
      setPlayingId(item.id);
    } catch (err) {
      if ((err as { name?: string })?.name !== "AbortError") {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusyId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleAddToTimeline = async (item: OpenverseAudioItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      const localPath = await ensureLocalFile(item);
      let realDur = item.duration;
      if (!realDur || realDur <= 0.2) {
        try {
          const info = await invoke<{ duration?: number }>("get_conversion_info", {
            inputPath: localPath,
          });
          if (info?.duration && info.duration > 0.2) realDur = info.duration;
        } catch {}
      }
      const track = toMusicTrack(item, realDur);
      const part =
        track.kind === "sfx"
          ? { start: 0, length: track.duration }
          : defaultPart(track, wantedLength);

      const overlayId = onAdd(track, localPath, part, undefined);
      setAddedIds((prev) => ({ ...prev, [item.id]: "timeline" }));
      window.setTimeout(() => {
        setAddedIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }, 1800);

      // Detect BPM & beats asynchronously for music tracks so Beat Sync works automatically.
      if (track.kind === "music" && overlayId) {
        invoke<TrackBeats>("detect_beats", { sourcePath: localPath })
          .then((b) => {
            if (b?.beats?.length) onLateBeats(overlayId, b);
          })
          .catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId((cur) => (cur === item.id ? null : cur));
    }
  };

  const handleAddToBin = async (item: OpenverseAudioItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      const localPath = await ensureLocalFile(item);
      window.dispatchEvent(
        new CustomEvent("briefcast:bin-media-drop", { detail: { paths: [localPath] } })
      );
      setAddedIds((prev) => ({ ...prev, [item.id]: "bin" }));
      window.setTimeout(() => {
        setAddedIds((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
      }, 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId((cur) => (cur === item.id ? null : cur));
    }
  };

  const chips = kind === "music" ? MUSIC_CHIPS : SFX_CHIPS;

  return (
    <div className="flex flex-col gap-2 flex-1 min-h-0">
      <audio
        ref={audioRef}
        preload="auto"
        onPause={() => setPlayingId(null)}
        onEnded={() => setPlayingId(null)}
      />

      {/* Search bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch({ q: query, nextKind: kind, nextCc0: cc0Only, page: 1 });
        }}
        className="flex items-center gap-1.5"
      >
        <label className="flex-1 flex items-center gap-1.5 h-7 px-2 rounded-md bg-white/[0.07] focus-within:ring-1 focus-within:ring-teal-400">
          <IoSearchOutline size={13} className="text-white/40 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={kind === "music" ? "Search real music, beats, lo-fi…" : "Search real SFX (whoosh, click, pop…)"}
            className="flex-1 min-w-0 bg-transparent text-xs text-white placeholder:text-white/35 outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} className="text-white/40 hover:text-white">
              <IoClose size={12} />
            </button>
          )}
        </label>
        <button
          type="submit"
          disabled={loading}
          className="h-7 px-2.5 rounded-md bg-teal-500/85 hover:bg-teal-400 disabled:opacity-40 text-[11px] font-semibold text-neutral-950 shrink-0"
        >
          Go
        </button>
      </form>

      {/* Category & License Safety Row */}
      <div className="flex items-center justify-between gap-1.5 text-[10px]">
        <div className="flex items-center gap-1 p-0.5 rounded-md bg-white/5">
          {(
            [
              ["music", "Music"],
              ["sfx", "SFX"],
            ] as const
          ).map(([val, lbl]) => (
            <button
              key={val}
              type="button"
              onClick={() => {
                setKind(val);
                if (val === "sfx" && query === "upbeat electronic") setQuery("whoosh pop");
                if (val === "music" && query === "whoosh pop") setQuery("upbeat electronic");
              }}
              className={`px-2 py-0.5 rounded transition-colors ${
                kind === val ? "bg-teal-500 text-neutral-950 font-semibold" : "text-white/60 hover:text-white"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setCc0Only((v) => !v)}
          title={
            cc0Only
              ? "Showing CC0 / Public Domain only (commercial use, zero attribution required)"
              : "Showing CC0 + CC-BY (commercial use; CC-BY tracks include a copyable credit line)"
          }
          className={`px-2 py-0.5 rounded-full border transition-colors ${
            cc0Only
              ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-200"
              : "bg-sky-500/15 border-sky-400/35 text-sky-200"
          }`}
        >
          {cc0Only ? "CC0 · No credit" : "CC0 + CC-BY"}
        </button>
      </div>

      {/* Starter Search Chips */}
      <div className="flex gap-1 overflow-x-auto pb-0.5 -mx-0.5 px-0.5 [scrollbar-width:none]">
        {chips.map((label) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              setQuery(label.toLowerCase());
              void runSearch({ q: label.toLowerCase(), nextKind: kind, nextCc0: cc0Only, page: 1 });
            }}
            className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] transition-colors ${
              query.trim().toLowerCase() === label.toLowerCase()
                ? "bg-teal-500 text-neutral-950 font-medium"
                : "bg-white/5 text-white/65 hover:bg-white/10 hover:text-white"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-red-500/15 border border-red-400/30 text-[10.5px] text-red-200">
          <span className="leading-snug">{error}</span>
          <button
            type="button"
            onClick={() => void runSearch({ q: query, nextKind: kind, nextCc0: cc0Only, page: 1 })}
            className="shrink-0 underline hover:text-white flex items-center gap-0.5"
          >
            <IoRefreshOutline size={11} /> Retry
          </button>
        </div>
      )}

      {/* Results list */}
      <div className="overflow-y-auto -mx-1 px-1 flex-1 min-h-0 space-y-1">
        {loading ? (
          <ul className="flex flex-col gap-1" aria-busy>
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="flex items-center gap-2 px-1.5 py-1.5">
                <div className="w-8 h-8 rounded-md bg-white/[0.06] animate-pulse shrink-0" />
                <div className="flex-1 flex flex-col gap-1.5">
                  <div className="h-2.5 w-3/4 rounded bg-white/[0.06] animate-pulse" />
                  <div className="h-2 w-1/2 rounded bg-white/[0.04] animate-pulse" />
                </div>
              </li>
            ))}
          </ul>
        ) : result && result.items.length > 0 ? (
          <>
            <div className="px-1 text-[9.5px] text-white/40 flex items-center justify-between">
              <span>{result.total.toLocaleString()} commercial-safe results</span>
              <span className="flex items-center gap-1">
                <IoGlobeOutline size={10} /> Openverse
              </span>
            </div>
            <ul className="flex flex-col gap-0.5">
              {result.items.map((item) => {
                const isPlaying = playingId === item.id;
                const isBusy = busyId === item.id;
                const addedState = addedIds[item.id];
                const isCc0 = item.licenseName.startsWith("CC0") || item.licenseName.startsWith("PDM");
                return (
                  <li
                    key={item.id}
                    className="group flex items-center gap-2 px-1.5 py-1.5 rounded-md hover:bg-white/[0.06] transition-colors"
                  >
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTogglePreview(item)}
                      style={tileStyle(item.id)}
                      title={isPlaying ? "Pause preview" : "Preview audio (downloads & caches locally)"}
                      className="w-8 h-8 rounded-md flex items-center justify-center text-white shrink-0 shadow-sm hover:brightness-110 disabled:opacity-60"
                    >
                      {isBusy ? (
                        <IoCloudDownloadOutline size={14} className="animate-pulse" />
                      ) : isPlaying ? (
                        <IoPause size={14} />
                      ) : (
                        <IoPlay size={14} className="translate-x-0.5" />
                      )}
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium text-white truncate" title={item.title}>
                        {item.title}
                      </div>
                      <div className="flex items-center gap-1.5 text-[9.5px] text-white/50 truncate">
                        <span className="truncate">{item.artist}</span>
                        <span>·</span>
                        <span className="tabular-nums shrink-0">
                          {item.duration > 0 ? formatTrackTime(item.duration) : "—"}
                        </span>
                        <span
                          className={`px-1 rounded text-[8.5px] font-semibold shrink-0 ${
                            isCc0 ? "bg-emerald-500/20 text-emerald-300" : "bg-sky-500/20 text-sky-300"
                          }`}
                          title={item.attribution ?? item.licenseName}
                        >
                          {isCc0 ? "CC0" : "CC-BY"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {!isCc0 && item.attribution && (
                        <button
                          type="button"
                          title="Copy CC-BY attribution credit"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.attribution ?? "");
                            setCopiedId(item.id);
                            window.setTimeout(() => setCopiedId((c) => (c === item.id ? null : c)), 1400);
                          }}
                          className="p-1 rounded text-white/40 hover:text-sky-300 hover:bg-white/10 opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          {copiedId === item.id ? <IoCheckmark size={11} /> : <IoCopyOutline size={11} />}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        title="Stage in Project Media Bin"
                        onClick={() => void handleAddToBin(item)}
                        className="p-1 rounded text-white/50 hover:text-emerald-300 hover:bg-white/10 transition-colors"
                      >
                        {addedState === "bin" ? <IoCheckmark size={12} className="text-emerald-400" /> : <IoFolderOutline size={12} />}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        title="Download & add straight onto timeline at playhead"
                        onClick={() => void handleAddToTimeline(item)}
                        className="p-1 rounded bg-white/10 hover:bg-teal-500 hover:text-neutral-950 text-white transition-colors"
                      >
                        {addedState === "timeline" ? <IoCheckmark size={13} className="text-emerald-300" /> : <IoAdd size={13} />}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>

            {result.page < result.pageCount && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() =>
                  void runSearch({
                    q: query,
                    nextKind: kind,
                    nextCc0: cc0Only,
                    page: result.page + 1,
                    append: true,
                  })
                }
                className="w-full py-1.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[10.5px] text-white/75 disabled:opacity-50"
              >
                {loadingMore ? "Loading more…" : "Load more results"}
              </button>
            )}
          </>
        ) : (
          <div className="py-8 text-center text-[11px] text-white/45">
            No matching commercial-safe tracks found. Try another keyword or switch to <strong>CC0 + CC-BY</strong>.
          </div>
        )}
      </div>

      <div className="pt-1.5 border-t border-white/10 flex items-center justify-between text-[9.5px] text-white/40">
        <span>Powered by Openverse · Zero API key</span>
        <span>Cached offline on disk</span>
      </div>
    </div>
  );
};

export default OpenverseAudioTab;
