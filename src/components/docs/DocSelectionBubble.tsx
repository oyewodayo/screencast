// components/docs/DocSelectionBubble.tsx
//
// Google-Docs / Notion-grade floating selection formatting bubble for Briefcast Docs.
// Appears smoothly above any non-empty text selection so formatting, highlighting, linking,
// heading conversion, and commenting never require trekking back up to the top toolbar.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import {
  MdClose,
  MdCode,
  MdFormatBold,
  MdFormatClear,
  MdFormatItalic,
  MdFormatQuote,
  MdFormatStrikethrough,
  MdFormatUnderlined,
  MdHighlight,
  MdLink,
  MdMyLocation,
  MdOutlineAddComment,
  MdPause,
  MdPlayArrow,
  MdSkipNext,
  MdSkipPrevious,
  MdStop,
  MdUnfoldMore,
  MdVolumeUp,
} from "react-icons/md";
import { tipProps } from "./DocToolbar";
import type { DocReadAloudController } from "../../hooks/useDocReadAloud";
import { extractSelectionSpeechChunks } from "../../utils/docReadAloud";
import { VOICES } from "../../utils/aiVoice";
import { applyTextCase, TEXT_CASE_OPTIONS, type TextCaseMode } from "../../utils/docTextCase";

const READ_ALOUD_SPEEDS = [0.85, 1, 1.15, 1.3] as const;

function nextReadAloudSpeed(current: number): number {
  const idx = READ_ALOUD_SPEEDS.findIndex((s) => Math.abs(s - current) < 0.04);
  return READ_ALOUD_SPEEDS[(idx + 1) % READ_ALOUD_SPEEDS.length];
}

interface DocSelectionBubbleProps {
  editor: Editor;
  disabled?: boolean;
  onOpenLink: () => void;
  onAddComment?: (text: string) => void;
  readAloud?: DocReadAloudController;
}

const BUBBLE_HEIGHT = 40;
const BUBBLE_MARGIN = 10;

const DocSelectionBubble: React.FC<DocSelectionBubbleProps> = ({
  editor,
  disabled = false,
  onOpenLink,
  onAddComment,
  readAloud,
}) => {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [commenting, setCommenting] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [caseOpen, setCaseOpen] = useState(false);
  const [, setRenderTick] = useState(0);

  const dismissTtsPrompt = readAloud?.dismissPrompt;

  // Only treat pointer drags that start inside the editor surface as text-selection drags.
  // Listening blindly on window would hide and unmount the bubble on pointerdown before any
  // bubble button's click event could fire.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (bubbleRef.current?.contains(target) || pillRef.current?.contains(target)) return;
      if (editor.view?.dom?.contains(target)) {
        setDragging(true);
        setCommenting(false);
        setCaseOpen(false);
        dismissTtsPrompt?.();
      } else {
        setCommenting(false);
        setCaseOpen(false);
        dismissTtsPrompt?.();
      }
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    };
  }, [editor, dismissTtsPrompt]);

  useEffect(() => {
    if (commenting) {
      requestAnimationFrame(() => commentInputRef.current?.focus());
    }
  }, [commenting]);

  useEffect(() => {
    const update = () => {
      if (disabled || dragging) {
        setPos(null);
        return;
      }
      const focusInsideBubble = !!bubbleRef.current && bubbleRef.current.contains(document.activeElement);
      if (!editor.isFocused && !commenting && !focusInsideBubble) {
        setPos(null);
        return;
      }
      const { selection } = editor.state;
      if (selection.empty || selection instanceof NodeSelection) {
        setPos(null);
        setCommenting(false);
        setCaseOpen(false);
        return;
      }
      const selectedText = editor.state.doc.textBetween(selection.from, selection.to, " ").trim();
      if (!selectedText) {
        setPos(null);
        setCommenting(false);
        setCaseOpen(false);
        return;
      }
      try {
        const start = editor.view.coordsAtPos(selection.from);
        const end = editor.view.coordsAtPos(selection.to);
        const midX = (start.left + end.right) / 2;
        const topY = Math.min(start.top, end.top) - BUBBLE_HEIGHT - BUBBLE_MARGIN;
        const bottomY = Math.max(start.bottom, end.bottom) + BUBBLE_MARGIN;
        const halfWidth = 215;
        const clampedLeft = Math.max(halfWidth, Math.min(window.innerWidth - halfWidth, midX));
        const finalTop = topY >= 56 ? topY : Math.min(window.innerHeight - BUBBLE_HEIGHT - 12, bottomY);
        setPos({ left: clampedLeft, top: finalTop });
        setRenderTick((n) => n + 1);
      } catch {
        setPos(null);
      }
    };

    const onBlur = () => {
      // Defer blur check one tick so clicking inside the bubble (e.g. quick-comment input)
      // does not prematurely hide the toolbar.
      requestAnimationFrame(update);
    };

    update();
    editor.on("selectionUpdate", update);
    editor.on("transaction", update);
    editor.on("focus", update);
    editor.on("blur", onBlur);
    window.addEventListener("scroll", update, true);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("transaction", update);
      editor.off("focus", update);
      editor.off("blur", onBlur);
      window.removeEventListener("scroll", update, true);
    };
  }, [editor, disabled, dragging, commenting]);

  const ttsNeedsPrompt = readAloud?.phase === "needs-download";
  const ttsDownloading = readAloud?.phase === "downloading";
  const ttsGenerating = readAloud?.phase === "generating";
  const ttsPlaying = readAloud?.phase === "playing";
  const ttsPaused = readAloud?.phase === "paused";
  const ttsBusy = ttsGenerating || ttsPlaying || ttsPaused;
  const ttsError = readAloud?.error ?? null;
  const downloadPct =
    readAloud?.downloadProgress && readAloud.downloadProgress.total > 0
      ? Math.min(100, Math.round((readAloud.downloadProgress.downloaded / readAloud.downloadProgress.total) * 100))
      : 0;

  // Keep a discreet bottom-center pill whenever read-aloud is active, prompting for first-time
  // download, downloading, or showing an error while the selection bubble isn't visible (e.g.
  // started from the toolbar's Voice -> Read out menu, or after clicking away from a selection).
  if (!pos) {
    if (!readAloud || (!ttsBusy && !ttsDownloading && !ttsNeedsPrompt && !ttsError)) return null;
    const snippet = readAloud.activeText
      ? readAloud.activeText.length > 44
        ? `${readAloud.activeText.slice(0, 44).trimEnd()}…`
        : readAloud.activeText
      : "";
    const multiChunk = readAloud.totalChunks > 1;
    return createPortal(
      <div
        ref={pillRef}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-neutral-900/95 dark:bg-neutral-800/95 backdrop-blur-md text-white text-xs shadow-2xl ring-1 ring-white/15 select-none print:hidden"
      >
        {ttsNeedsPrompt ? (
          <>
            <MdVolumeUp size={15} className="text-blue-400 shrink-0" />
            <span className="text-neutral-200 whitespace-nowrap">
              Download offline voice (~{readAloud.downloadMb} MB)?
            </span>
            <button
              type="button"
              onClick={readAloud.confirmDownload}
              className="px-2.5 py-0.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-medium transition-colors cursor-pointer"
            >
              Download
            </button>
            <button
              type="button"
              onClick={readAloud.dismissPrompt}
              className="px-2 py-0.5 rounded-md text-neutral-300 hover:bg-white/10 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </>
        ) : ttsDownloading ? (
          <>
            <span className="h-3 w-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin shrink-0" />
            <span className="tabular-nums">Downloading voice… {downloadPct}%</span>
            <div className="w-20 h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div className="h-full bg-blue-500 transition-all" style={{ width: `${downloadPct}%` }} />
            </div>
            <button
              type="button"
              onClick={readAloud.cancelDownload}
              className="px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-neutral-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </>
        ) : ttsError ? (
          <>
            <span className="text-red-300 max-w-[300px] truncate">{ttsError}</span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={readAloud.clearError}
              className="h-5 w-5 inline-flex items-center justify-center rounded-md text-neutral-300 hover:bg-white/10 cursor-pointer"
            >
              <MdClose size={14} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={readAloud.canLocate ? readAloud.scrollToCurrent : undefined}
              disabled={!readAloud.canLocate}
              title={snippet ? `${readAloud.canLocate ? "Scroll to position — " : ""}“${snippet}”` : readAloud.canLocate ? "Scroll to current reading position" : undefined}
              className="flex items-center gap-1.5 min-w-0 text-left disabled:cursor-default cursor-pointer group"
            >
              {ttsGenerating ? (
                <span className="h-3 w-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin shrink-0" />
              ) : (
                <MdVolumeUp size={15} className={`text-blue-400 shrink-0 ${ttsPlaying ? "animate-pulse" : "opacity-60"}`} />
              )}
              {ttsGenerating ? (
                <span className="text-neutral-200 whitespace-nowrap">Loading…</span>
              ) : ttsPaused ? (
                <span className="text-neutral-200 whitespace-nowrap">Paused</span>
              ) : !multiChunk ? (
                <span className="text-neutral-200 whitespace-nowrap">Reading</span>
              ) : null}
              {multiChunk && (
                <span className="text-neutral-300 tabular-nums whitespace-nowrap font-medium">
                  {readAloud.chunkIndex + 1}/{readAloud.totalChunks}
                </span>
              )}
            </button>
            <div className="flex items-center gap-1 pl-1.5 border-l border-white/15">
              <button
                type="button"
                title="Reading speed (click to cycle)"
                aria-label={`Reading speed ${readAloud.speed}x`}
                onClick={() => readAloud.setSpeed(nextReadAloudSpeed(readAloud.speed))}
                className="h-6 px-1.5 inline-flex items-center justify-center rounded-md bg-white/10 hover:bg-white/20 text-[11px] font-semibold tabular-nums text-neutral-100 transition-colors cursor-pointer"
              >
                {Number.isInteger(readAloud.speed) ? `${readAloud.speed}.0×` : `${readAloud.speed}×`}
              </button>
              <select
                aria-label="Reading voice"
                title="Switch reading voice"
                value={readAloud.voice}
                onChange={(e) => readAloud.setVoice(e.target.value)}
                className="h-6 max-w-[78px] px-1 rounded-md bg-white/10 hover:bg-white/20 text-[11px] font-medium text-neutral-100 outline-none cursor-pointer"
              >
                {VOICES.map((v) => (
                  <option key={v.id} value={v.id} className="bg-neutral-900 text-white">
                    {v.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                title={readAloud.autoScroll ? "Auto-scroll on (click to disable)" : "Auto-scroll off (click to enable)"}
                aria-label="Toggle auto-scroll while reading"
                aria-pressed={readAloud.autoScroll}
                onClick={readAloud.toggleAutoScroll}
                className={`h-6 px-1.5 inline-flex items-center gap-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  readAloud.autoScroll
                    ? "bg-blue-500/25 text-blue-300 hover:bg-blue-500/35"
                    : "text-neutral-400 hover:text-neutral-200 hover:bg-white/10"
                }`}
              >
                <MdUnfoldMore size={13} />
                <span className="hidden sm:inline">Follow</span>
              </button>
              {readAloud.canLocate && (
                <button
                  type="button"
                  title="Scroll to current reading position"
                  aria-label="Scroll to current reading position"
                  onClick={readAloud.scrollToCurrent}
                  className="h-6 w-6 inline-flex items-center justify-center rounded-md text-blue-300 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
                >
                  <MdMyLocation size={14} />
                </button>
              )}
              {multiChunk && (
                <button
                  type="button"
                  title="Previous section"
                  aria-label="Previous section"
                  disabled={readAloud.chunkIndex === 0 && !ttsPlaying}
                  onClick={readAloud.prevChunk}
                  className="h-6 w-6 inline-flex items-center justify-center rounded-md text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <MdSkipPrevious size={15} />
                </button>
              )}
              {!ttsGenerating && (
                <button
                  type="button"
                  title={ttsPaused ? "Resume (Space)" : "Pause (Space)"}
                  aria-label={ttsPaused ? "Resume" : "Pause"}
                  onClick={readAloud.togglePause}
                  className="h-6 w-6 inline-flex items-center justify-center rounded-md text-white bg-white/10 hover:bg-white/20 transition-colors cursor-pointer"
                >
                  {ttsPaused ? <MdPlayArrow size={15} /> : <MdPause size={14} />}
                </button>
              )}
              {multiChunk && (
                <button
                  type="button"
                  title="Next section"
                  aria-label="Next section"
                  disabled={readAloud.chunkIndex + 1 >= readAloud.totalChunks}
                  onClick={readAloud.nextChunk}
                  className="h-6 w-6 inline-flex items-center justify-center rounded-md text-neutral-200 hover:bg-white/15 disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <MdSkipNext size={15} />
                </button>
              )}
              <button
                type="button"
                title="Stop reading (Esc)"
                aria-label="Stop reading"
                onClick={readAloud.stop}
                className="ml-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white font-medium transition-colors cursor-pointer"
              >
                <MdStop size={13} />
                Stop
              </button>
            </div>
          </>
        )}
      </div>,
      document.body
    );
  }

  const btn = (active: boolean) =>
    `h-7 min-w-7 px-1.5 inline-flex items-center justify-center rounded-md text-xs transition-colors cursor-pointer ${
      active
        ? "bg-blue-600 text-white"
        : "text-neutral-200 hover:bg-white/15 hover:text-white"
    }`;

  // Preserve editor focus & selection whenever clicking toolbar buttons (but allow input focus).
  const keepSelection = (e: React.SyntheticEvent) => {
    if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onLink = editor.isActive("link");
  const linkUnderlineOff = editor.getAttributes("link").underlineOff === true;
  const underlineActive = onLink ? !linkUnderlineOff : editor.isActive("underline");

  const runCmd = (fn: () => void) => {
    fn();
    setRenderTick((n) => n + 1);
  };

  const submitQuickComment = () => {
    const trimmed = commentDraft.trim();
    if (!trimmed || !onAddComment) return;
    onAddComment(trimmed);
    setCommentDraft("");
    setCommenting(false);
    editor.commands.focus();
  };

  const handleReadAloudClick = () => {
    if (!readAloud) return;
    if (ttsBusy) {
      readAloud.stop();
      return;
    }
    const { selection, doc } = editor.state;
    const chunks = extractSelectionSpeechChunks(doc, selection.from, selection.to);
    if (chunks.length > 0) readAloud.speakChunks(chunks, "selection");
  };

  return createPortal(
    <div
      ref={bubbleRef}
      onMouseDown={keepSelection}
      onPointerDown={keepSelection}
      style={{ left: pos.left, top: pos.top, transform: "translateX(-50%)" }}
      className="fixed z-[70] flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-neutral-900/95 dark:bg-neutral-800/95 backdrop-blur-md text-white shadow-2xl ring-1 ring-white/15 select-none print:hidden"
    >
      {ttsNeedsPrompt && readAloud ? (
        <div className="flex items-center gap-2 px-1.5 py-0.5 text-xs">
          <MdVolumeUp size={15} className="text-blue-400 shrink-0" />
          <span className="text-neutral-200 whitespace-nowrap">
            Download offline voice (~{readAloud.downloadMb} MB)?
          </span>
          <button
            type="button"
            onClick={readAloud.confirmDownload}
            className="h-6 px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors cursor-pointer"
          >
            Download
          </button>
          <button
            type="button"
            onClick={readAloud.dismissPrompt}
            className="h-6 px-2 rounded-md text-xs text-neutral-300 hover:bg-white/10 transition-colors cursor-pointer"
          >
            Cancel
          </button>
        </div>
      ) : ttsDownloading && readAloud ? (
        <div className="flex items-center gap-2 px-1.5 py-0.5 text-xs">
          <span className="h-3.5 w-3.5 rounded-full border-2 border-blue-400 border-t-transparent animate-spin shrink-0" />
          <span className="text-neutral-200 whitespace-nowrap tabular-nums">
            Downloading voice… {downloadPct}%
          </span>
          <div className="w-20 h-1.5 rounded-full bg-white/15 overflow-hidden">
            <div className="h-full bg-blue-500 transition-all" style={{ width: `${downloadPct}%` }} />
          </div>
          <button
            type="button"
            onClick={readAloud.cancelDownload}
            className="h-6 px-2 rounded-md text-xs text-neutral-300 hover:bg-white/10 transition-colors cursor-pointer"
          >
            Cancel
          </button>
        </div>
      ) : ttsError && readAloud ? (
        <div className="flex items-center gap-2 px-1.5 py-0.5 text-xs max-w-[340px]">
          <span className="text-red-300 truncate">{ttsError}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={readAloud.clearError}
            className="h-6 w-6 inline-flex items-center justify-center rounded-md text-neutral-300 hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <MdClose size={14} />
          </button>
        </div>
      ) : commenting ? (
        <form
          className="flex items-center gap-1.5 px-1"
          onSubmit={(e) => {
            e.preventDefault();
            submitQuickComment();
          }}
        >
          <input
            ref={commentInputRef}
            type="text"
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setCommenting(false);
                editor.commands.focus();
              }
            }}
            placeholder="Add a comment…"
            className="w-52 h-7 px-2 rounded-md bg-white/10 text-xs text-white placeholder:text-neutral-400 border border-white/15 outline-none focus:border-blue-400"
          />
          <button
            type="submit"
            disabled={!commentDraft.trim()}
            className="h-7 px-2.5 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-xs font-medium text-white transition-colors"
          >
            Comment
          </button>
          <button
            type="button"
            onClick={() => {
              setCommenting(false);
              editor.commands.focus();
            }}
            className="h-7 px-2 rounded-md text-xs text-neutral-300 hover:bg-white/10"
          >
            Cancel
          </button>
        </form>
      ) : (
        <>
          <button
            type="button"
            {...tipProps("Heading 2")}
            aria-label="Heading 2"
            onClick={() => runCmd(() => editor.chain().focus().toggleHeading({ level: 2 }).run())}
            className={`${btn(editor.isActive("heading", { level: 2 }))} font-semibold text-[11px]`}
          >
            H2
          </button>
          <button
            type="button"
            {...tipProps("Heading 3")}
            aria-label="Heading 3"
            onClick={() => runCmd(() => editor.chain().focus().toggleHeading({ level: 3 }).run())}
            className={`${btn(editor.isActive("heading", { level: 3 }))} font-semibold text-[11px]`}
          >
            H3
          </button>
          <span className="w-px h-4 bg-white/15 mx-0.5" />
          <button
            type="button"
            {...tipProps("Bold (Ctrl+B)")}
            aria-label="Bold"
            onClick={() => runCmd(() => editor.chain().focus().toggleBold().run())}
            className={btn(editor.isActive("bold"))}
          >
            <MdFormatBold size={16} />
          </button>
          <button
            type="button"
            {...tipProps("Italic (Ctrl+I)")}
            aria-label="Italic"
            onClick={() => runCmd(() => editor.chain().focus().toggleItalic().run())}
            className={btn(editor.isActive("italic"))}
          >
            <MdFormatItalic size={16} />
          </button>
          <button
            type="button"
            {...tipProps("Underline (Ctrl+U)")}
            aria-label="Underline"
            onClick={() =>
              runCmd(() =>
                onLink
                  ? editor.chain().focus().updateAttributes("link", { underlineOff: !linkUnderlineOff }).run()
                  : editor.chain().focus().toggleUnderline().run()
              )
            }
            className={btn(underlineActive)}
          >
            <MdFormatUnderlined size={16} />
          </button>
          <button
            type="button"
            {...tipProps("Strikethrough")}
            aria-label="Strikethrough"
            onClick={() => runCmd(() => editor.chain().focus().toggleStrike().run())}
            className={btn(editor.isActive("strike"))}
          >
            <MdFormatStrikethrough size={15} />
          </button>
          <button
            type="button"
            {...tipProps("Inline code")}
            aria-label="Inline code"
            onClick={() => runCmd(() => editor.chain().focus().toggleCode().run())}
            className={btn(editor.isActive("code"))}
          >
            <MdCode size={15} />
          </button>
          <button
            type="button"
            {...tipProps("Highlight")}
            aria-label="Highlight"
            onClick={() =>
              runCmd(() =>
                editor.isActive("highlight")
                  ? editor.chain().focus().unsetHighlight().run()
                  : editor.chain().focus().setHighlight({ color: "#fef08a" }).run()
              )
            }
            className={btn(editor.isActive("highlight"))}
          >
            <MdHighlight size={15} />
          </button>
          <div className="relative">
            <button
              type="button"
              {...tipProps("Change case")}
              aria-label="Change case"
              aria-expanded={caseOpen}
              onClick={() => setCaseOpen((o) => !o)}
              className={`${btn(caseOpen)} font-semibold text-[11px] tracking-tight`}
            >
              Aa
            </button>
            {caseOpen && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.preventDefault()}
                className="absolute left-1/2 -translate-x-1/2 top-full mt-2 w-52 py-1 rounded-xl bg-neutral-900/98 dark:bg-neutral-800/98 backdrop-blur-md text-white shadow-2xl ring-1 ring-white/15 z-10"
              >
                {TEXT_CASE_OPTIONS.map((opt) => (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => {
                      applyTextCase(editor, opt.mode as TextCaseMode);
                      setCaseOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-left text-xs text-neutral-100 hover:bg-white/12 transition-colors cursor-pointer"
                  >
                    <span className="w-6 text-center font-semibold text-[11px] text-blue-300 shrink-0">{opt.badge}</span>
                    <span className="flex-1 truncate">{opt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="w-px h-4 bg-white/15 mx-0.5" />
          <button
            type="button"
            {...tipProps("Quote")}
            aria-label="Quote"
            onClick={() => runCmd(() => editor.chain().focus().toggleBlockquote().run())}
            className={btn(editor.isActive("blockquote"))}
          >
            <MdFormatQuote size={16} />
          </button>
          <button
            type="button"
            {...tipProps("Insert link (Ctrl+K)")}
            aria-label="Insert link"
            onClick={onOpenLink}
            className={btn(onLink)}
          >
            <MdLink size={16} />
          </button>
          {onAddComment && (
            <button
              type="button"
              {...tipProps("Add comment")}
              aria-label="Add comment"
              onClick={() => setCommenting(true)}
              className={btn(false)}
            >
              <MdOutlineAddComment size={15} />
            </button>
          )}
          {readAloud && (
            <button
              type="button"
              {...tipProps(
                ttsGenerating ? "Generating speech… (click to stop)" : ttsPlaying ? "Stop reading" : "Read aloud"
              )}
              aria-label={ttsBusy ? "Stop reading" : "Read aloud"}
              onClick={handleReadAloudClick}
              className={btn(ttsBusy)}
            >
              {ttsGenerating ? (
                <span className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              ) : ttsPlaying ? (
                <MdStop size={16} />
              ) : (
                <MdVolumeUp size={16} />
              )}
            </button>
          )}
          <button
            type="button"
            {...tipProps("Clear formatting")}
            aria-label="Clear formatting"
            onClick={() => runCmd(() => editor.chain().focus().unsetAllMarks().clearNodes().run())}
            className={btn(false)}
          >
            <MdFormatClear size={15} />
          </button>
        </>
      )}
    </div>,
    document.body
  );
};

export default DocSelectionBubble;
