// ScreenOcrLayer.tsx
//
// Drag-to-select screen text extraction ("Copy Text") on the annotation overlay - mirrors
// ScreenBlurLayer's direct on-screen box selection UX. Drag a rectangle over any image, video,
// Zoom screen share, terminal, or window: on release, the selection outline clears for a frame so
// the capture sees pure underlying pixels, Rust runs platform-native high-accuracy OCR and copies
// the text to the OS clipboard, detected words flash briefly on screen, and a compact floating
// popover shows the copied text (editable, with a "Single line" unwrap helper for terminal
// commands and wrapped URLs).
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { IoCheckmark, IoClose, IoCopyOutline, IoScanOutline } from 'react-icons/io5';
import GrammarHighlightedField from './common/GrammarHighlightedField';
import { trackEvent } from '../utils/telemetry';

export interface OcrWordBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence?: number;
}

export interface OcrLineBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  words: OcrWordBox[];
}

export interface ScreenOcrResponse {
  text: string;
  lines: OcrLineBox[];
  lineCount: number;
  wordCount: number;
  engine: string;
  copied: boolean;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ScreenOcrLayerProps {
  interactive: boolean;
  onStartDrag?: () => void;
  /** Temporarily hides ink canvases & toolbar during desktop capture so drawn strokes never corrupt OCR. */
  onCaptureVisibility?: (capturing: boolean) => void;
}

interface ExtractionResult {
  rect: Rect;
  text: string;
  words: OcrWordBox[];
  lineCount: number;
  wordCount: number;
  engine: string;
  copied: boolean;
  error?: string;
}

const MIN_SELECT_PX = 10;

const fromPoints = (ax: number, ay: number, bx: number, by: number): Rect => ({
  x: Math.min(ax, bx),
  y: Math.min(ay, by),
  width: Math.abs(bx - ax),
  height: Math.abs(by - ay),
});

const nextPaint = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

const ScreenOcrLayer: React.FC<ScreenOcrLayerProps> = ({ interactive, onStartDrag, onCaptureVisibility }) => {
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const [dragRect, setDragRect] = useState<Rect | null>(null);
  const [capturingRect, setCapturingRect] = useState<Rect | null>(null);
  const [result, setResult] = useState<ExtractionResult | null>(null);
  const [draftText, setDraftText] = useState('');
  const [showHighlights, setShowHighlights] = useState(false);
  const [copyBadge, setCopyBadge] = useState<'copied' | 'single' | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const badgeTimerRef = useRef<number | null>(null);
  const reqIdRef = useRef(0);

  // Clear state when leaving Copy Text mode.
  useEffect(() => {
    if (!interactive) {
      dragOriginRef.current = null;
      setDragRect(null);
      setCapturingRect(null);
      setResult(null);
      setShowHighlights(false);
    }
  }, [interactive]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (badgeTimerRef.current !== null) window.clearTimeout(badgeTimerRef.current);
    },
    []
  );

  const flashCopyBadge = (kind: 'copied' | 'single') => {
    setCopyBadge(kind);
    if (badgeTimerRef.current !== null) window.clearTimeout(badgeTimerRef.current);
    badgeTimerRef.current = window.setTimeout(() => setCopyBadge(null), 1600);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    onStartDrag?.();
    setResult(null);
    setShowHighlights(false);
    dragOriginRef.current = { x: e.clientX, y: e.clientY };
    setDragRect({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    e.stopPropagation();
    setDragRect(fromPoints(origin.x, origin.y, e.clientX, e.clientY));
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    dragOriginRef.current = null;
    if (!origin) return;
    e.stopPropagation();
    const rect = fromPoints(origin.x, origin.y, e.clientX, e.clientY);
    setDragRect(null);

    if (rect.width < MIN_SELECT_PX || rect.height < MIN_SELECT_PX) {
      return;
    }

    const reqId = ++reqIdRef.current;
    // Temporarily hide annotation ink & floating toolbar and wait two frames so BitBlt/CG capture
    // reads pure underlying pixels without red strokes or overlay borders cutting across letters.
    onCaptureVisibility?.(true);
    await nextPaint();
    if (reqId !== reqIdRef.current) {
      onCaptureVisibility?.(false);
      return;
    }

    setCapturingRect(rect);
    try {
      const res = await invoke<ScreenOcrResponse>('screen_ocr_region', { rect, copy: true });
      onCaptureVisibility?.(false);
      if (reqId !== reqIdRef.current) return;
      const words = res.lines.flatMap((l) => l.words);
      setResult({
        rect,
        text: res.text,
        words,
        lineCount: res.lineCount,
        wordCount: res.wordCount,
        engine: res.engine,
        copied: res.copied,
      });
      setDraftText(res.text);
      if (words.length > 0) {
        setShowHighlights(true);
        if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => setShowHighlights(false), 2400);
      }
      if (res.copied) flashCopyBadge('copied');
      trackEvent('screen_ocr_copied', {
        wordCount: res.wordCount,
        lineCount: res.lineCount,
        engine: res.engine || 'unknown',
      });
    } catch (err) {
      onCaptureVisibility?.(false);
      if (reqId !== reqIdRef.current) return;
      setResult({
        rect,
        text: '',
        words: [],
        lineCount: 0,
        wordCount: 0,
        engine: '',
        copied: false,
        error: err instanceof Error ? err.message : String(err),
      });
      setDraftText('');
    } finally {
      if (reqId === reqIdRef.current) setCapturingRect(null);
    }
  };

  const handleCopyEdited = async () => {
    if (!draftText.trim()) return;
    try {
      await invoke('screen_ocr_copy_text', { text: draftText });
      flashCopyBadge('copied');
    } catch (err) {
      console.error('Copy OCR text failed:', err);
    }
  };

  const handleCopySingleLine = async () => {
    const collapsed = draftText.replace(/\s*\r?\n+\s*/g, ' ').trim();
    if (!collapsed) return;
    try {
      await invoke('screen_ocr_copy_text', { text: collapsed });
      setDraftText(collapsed);
      flashCopyBadge('single');
    } catch (err) {
      console.error('Copy single-line OCR text failed:', err);
    }
  };

  if (!interactive) return null;

  // Position the floating result card cleanly beneath (or above) the selected area, clamped to viewport.
  const cardStyle = (() => {
    if (!result) return undefined;
    const cardW = 360;
    const estH = result.text ? 210 : 100;
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(pad, Math.min(result.rect.x, vw - cardW - pad));
    const below = result.rect.y + result.rect.height + 10;
    const above = result.rect.y - estH - 10;
    const top = below + estH <= vh - 88 ? below : above >= pad ? above : Math.max(pad, vh - estH - 96);
    return { left, top, width: cardW };
  })();

  return (
    <div
      className="absolute inset-0 select-none"
      style={{ cursor: 'crosshair', pointerEvents: 'auto' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => void handlePointerUp(e)}
      onPointerCancel={() => {
        dragOriginRef.current = null;
        setDragRect(null);
      }}
    >
      {/* Top hint pill when idle so the user knows they're in Copy Text mode. */}
      {!dragRect && !capturingRect && !result && (
        <div className="pointer-events-none fixed top-6 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-neutral-900/90 text-white text-xs font-medium shadow-xl ring-1 ring-white/15 backdrop-blur-md">
          <IoScanOutline size={14} className="text-emerald-400" />
          <span>Drag over any text on screen to copy · Esc to exit</span>
        </div>
      )}

      {/* Active drag selection marquee: outer outline only so interior pixels stay completely clear. */}
      {dragRect && dragRect.width >= 2 && dragRect.height >= 2 && (
        <div
          className="absolute pointer-events-none rounded-[4px]"
          style={{
            left: dragRect.x,
            top: dragRect.y,
            width: dragRect.width,
            height: dragRect.height,
            outline: '2px solid rgba(52, 211, 153, 0.95)',
            outlineOffset: 1,
            boxShadow: '0 0 0 1px rgba(0,0,0,0.45)',
          }}
        >
          <span className="absolute left-0 -top-7 px-2 py-0.5 rounded-md bg-neutral-900/90 text-white text-[11px] font-medium tabular-nums whitespace-nowrap ring-1 ring-white/15">
            {Math.round(dragRect.width)} × {Math.round(dragRect.height)} · Release to copy text
          </span>
        </div>
      )}

      {/* Subtle scanning frame while OCR runs (~30-80ms). */}
      {capturingRect && (
        <div
          className="absolute pointer-events-none rounded-[4px] border-2 border-emerald-400/90 bg-emerald-400/10 animate-pulse"
          style={{
            left: capturingRect.x,
            top: capturingRect.y,
            width: capturingRect.width,
            height: capturingRect.height,
          }}
        >
          <span className="absolute left-0 -top-7 px-2 py-0.5 rounded-md bg-neutral-900/90 text-emerald-300 text-[11px] font-medium whitespace-nowrap ring-1 ring-emerald-400/30">
            Reading text…
          </span>
        </div>
      )}

      {/* Brief highlight flash over every recognized word box so the user sees exactly what was read. */}
      {result && showHighlights && (
        <div
          className="absolute pointer-events-none"
          style={{
            left: result.rect.x,
            top: result.rect.y,
            width: result.rect.width,
            height: result.rect.height,
            outline: '1.5px dashed rgba(52, 211, 153, 0.7)',
            outlineOffset: 2,
          }}
        >
          {result.words.map((w, i) => (
            <div
              key={`${i}-${w.x}-${w.y}`}
              className="absolute rounded-[2px] bg-emerald-400/25 ring-1 ring-emerald-300/60"
              style={{ left: w.x, top: w.y, width: w.width, height: w.height }}
            />
          ))}
        </div>
      )}

      {/* Compact editable result card right beside the selected region. */}
      {result && cardStyle && (
        <div
          className="absolute rounded-2xl bg-neutral-900/95 backdrop-blur-md text-white shadow-2xl ring-1 ring-white/15 p-3 space-y-2.5 select-text"
          style={{ ...cardStyle, cursor: 'default' }}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {result.error ? (
                <span className="text-xs font-semibold text-red-300 truncate">Text extraction failed</span>
              ) : result.text.trim() ? (
                <>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] font-semibold">
                    <IoCheckmark size={12} />
                    {copyBadge === 'single' ? 'Copied single line' : 'Copied'}
                  </span>
                  <span className="text-[11px] text-white/60 truncate">
                    {result.lineCount} {result.lineCount === 1 ? 'line' : 'lines'} · {result.wordCount}{' '}
                    {result.wordCount === 1 ? 'word' : 'words'}
                  </span>
                </>
              ) : (
                <span className="text-xs font-medium text-amber-300">No text detected in selection</span>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => {
                setResult(null);
                setShowHighlights(false);
              }}
              className="w-6 h-6 flex items-center justify-center rounded-lg text-white/60 hover:text-white hover:bg-white/10"
            >
              <IoClose size={14} />
            </button>
          </div>

          {result.error ? (
            <p className="text-xs text-red-200/90 leading-relaxed">{result.error}</p>
          ) : result.text.trim() ? (
            <>
              <GrammarHighlightedField
                value={draftText}
                surface="dark"
                rows={Math.min(7, Math.max(2, result.lineCount))}
                onChange={(next, appliedFix) => {
                  setDraftText(next);
                  if (appliedFix && next.trim()) {
                    void invoke('screen_ocr_copy_text', { text: next })
                      .then(() => flashCopyBadge('copied'))
                      .catch(() => {});
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-white/40 truncate">{result.engine}</span>
                <div className="flex items-center gap-1.5">
                  {draftText.includes('\n') && (
                    <button
                      type="button"
                      onClick={() => void handleCopySingleLine()}
                      className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-medium text-white/85 transition-colors"
                    >
                      Single line
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyEdited()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-neutral-950 text-[11px] font-semibold transition-colors"
                  >
                    {copyBadge ? <IoCheckmark size={13} /> : <IoCopyOutline size={12} />}
                    {copyBadge ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <p className="text-[11px] text-white/60">
              Try dragging a slightly wider box around the text, or zoom in if the font is very small.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default ScreenOcrLayer;
