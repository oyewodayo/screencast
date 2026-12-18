// utils/docReadAloudExtension.ts
//
// Non-destructive ProseMirror decoration plugin for real-time Docs Read Aloud highlighting:
//   - Draws a soft passage tint across the active spoken chunk (`doc-read-aloud-chunk`).
//   - Draws a crisp moving highlight on the exact word or math equation currently being spoken
//     (`doc-read-aloud-word`), mapped through document transactions so editing above never shifts
//     or breaks decorations, and never touching the Y.Doc or undo history.
//   - Provides `scrollToReadAloudPosition(editor)` to smoothly center the active reading position
//     in the viewport with a subtle visual locate pulse.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface ReadAloudRange {
  from: number;
  to: number;
  isAtom?: boolean;
}

export interface ReadAloudHighlightState {
  chunkRange: ReadAloudRange | null;
  wordRange: ReadAloudRange | null;
  pulseId: number;
}

type ReadAloudMeta =
  | { kind: "set"; chunkRange: ReadAloudRange | null; wordRange: ReadAloudRange | null }
  | { kind: "pulse" }
  | { kind: "clear" };

export const readAloudPluginKey = new PluginKey<ReadAloudHighlightState>("docReadAloud");

const EMPTY: ReadAloudHighlightState = { chunkRange: null, wordRange: null, pulseId: 0 };

function mapRange(range: ReadAloudRange | null, tr: import("@tiptap/pm/state").Transaction): ReadAloudRange | null {
  if (!range) return null;
  const from = tr.mapping.map(range.from, 1);
  const to = tr.mapping.map(range.to, -1);
  if (to <= from) return null;
  return { ...range, from, to };
}

function clampRange(state: EditorState, range: ReadAloudRange | null): ReadAloudRange | null {
  if (!range) return null;
  const max = state.doc.content.size;
  const from = Math.max(0, Math.min(range.from, max));
  const to = Math.max(0, Math.min(range.to, max));
  return to > from ? { ...range, from, to } : null;
}

export function getReadAloudHighlight(state: EditorState): ReadAloudHighlightState {
  return readAloudPluginKey.getState(state) ?? EMPTY;
}

export function setReadAloudHighlight(
  editor: Editor | null,
  chunkRange: ReadAloudRange | null,
  wordRange: ReadAloudRange | null
): void {
  if (!editor || editor.isDestroyed) return;
  const current = getReadAloudHighlight(editor.state);
  const sameChunk =
    current.chunkRange?.from === chunkRange?.from &&
    current.chunkRange?.to === chunkRange?.to &&
    current.chunkRange?.isAtom === chunkRange?.isAtom;
  const sameWord =
    current.wordRange?.from === wordRange?.from &&
    current.wordRange?.to === wordRange?.to &&
    current.wordRange?.isAtom === wordRange?.isAtom;
  if (sameChunk && sameWord) return;

  const meta: ReadAloudMeta =
    chunkRange === null && wordRange === null
      ? { kind: "clear" }
      : { kind: "set", chunkRange, wordRange };
  editor.view.dispatch(editor.state.tr.setMeta(readAloudPluginKey, meta));
}

export function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (/(auto|scroll)/.test(style.overflowY) && cur.scrollHeight > cur.clientHeight + 4) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Gently smooth-scrolls the document container ONLY when the active spoken word nears the bottom
 * (or sits above the top edge) of the visible reading band. Never triggers the manual locate pulse
 * and never fights the viewport when the spoken line is already comfortably visible.
 */
export function autoScrollToReadAloudPosition(editor: Editor | null): boolean {
  if (!editor || editor.isDestroyed) return false;
  const dom = editor.view.dom;
  const marked =
    dom.querySelector<HTMLElement>(".doc-read-aloud-word") ??
    dom.querySelector<HTMLElement>(".doc-read-aloud-chunk");
  if (!marked) return false;

  const scroller = findScrollParent(marked);
  const elRect = marked.getBoundingClientRect();
  if (elRect.height === 0 && elRect.width === 0) return false;

  if (scroller) {
    const box = scroller.getBoundingClientRect();
    // Leave generous clearance at the bottom for the floating Read Aloud pill (~88px).
    const topSafe = box.top + Math.min(80, box.height * 0.14);
    const bottomSafe = box.bottom - Math.max(96, box.height * 0.24);
    if (elRect.top >= topSafe && elRect.bottom <= bottomSafe) {
      return false; // Already comfortably in view.
    }
    const desiredTopOffset = Math.max(72, box.height * 0.28);
    const targetScrollTop = Math.max(0, scroller.scrollTop + (elRect.top - box.top) - desiredTopOffset);
    scroller.scrollTo({ top: targetScrollTop, behavior: "smooth" });
    return true;
  }

  const vh = window.innerHeight || 800;
  if (elRect.top >= vh * 0.14 && elRect.bottom <= vh - Math.max(96, vh * 0.24)) {
    return false;
  }
  marked.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
}

export function scrollToReadAloudPosition(editor: Editor | null): boolean {
  if (!editor || editor.isDestroyed) return false;
  const st = getReadAloudHighlight(editor.state);
  const target = st.wordRange ?? st.chunkRange;
  if (!target) return false;

  // Trigger a gentle pulse on the active highlight so the eye locks onto it immediately.
  editor.view.dispatch(editor.state.tr.setMeta(readAloudPluginKey, { kind: "pulse" } satisfies ReadAloudMeta));

  const scrollNow = () => {
    if (editor.isDestroyed) return;
    const dom = editor.view.dom;
    const marked =
      dom.querySelector<HTMLElement>(".doc-read-aloud-word") ??
      dom.querySelector<HTMLElement>(".doc-read-aloud-chunk");
    if (marked) {
      marked.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    try {
      const clamped = Math.max(0, Math.min(target.from, editor.state.doc.content.size));
      const resolved = editor.view.domAtPos(clamped);
      const el =
        resolved.node instanceof HTMLElement
          ? resolved.node
          : resolved.node.parentElement;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      // ignore invalid pos
    }
  };

  requestAnimationFrame(scrollNow);
  return true;
}

const DocReadAloud = Extension.create({
  name: "docReadAloud",

  addProseMirrorPlugins() {
    return [
      new Plugin<ReadAloudHighlightState>({
        key: readAloudPluginKey,
        state: {
          init: () => EMPTY,
          apply(tr, value) {
            let next = value;
            if (tr.docChanged && (value.chunkRange || value.wordRange)) {
              next = {
                ...value,
                chunkRange: mapRange(value.chunkRange, tr),
                wordRange: mapRange(value.wordRange, tr),
              };
            }
            const meta = tr.getMeta(readAloudPluginKey) as ReadAloudMeta | undefined;
            if (!meta) return next;
            if (meta.kind === "clear") return EMPTY;
            if (meta.kind === "pulse") return { ...next, pulseId: next.pulseId + 1 };
            return {
              chunkRange: meta.chunkRange,
              wordRange: meta.wordRange,
              pulseId: next.pulseId,
            };
          },
        },
        props: {
          decorations(state) {
            const st = getReadAloudHighlight(state);
            const chunk = clampRange(state, st.chunkRange);
            const word = clampRange(state, st.wordRange);
            if (!chunk && !word) return null;

            const decos: Decoration[] = [];
            if (chunk) {
              decos.push(
                chunk.isAtom
                  ? Decoration.node(chunk.from, chunk.to, { class: "doc-read-aloud-chunk doc-read-aloud-atom" })
                  : Decoration.inline(chunk.from, chunk.to, { class: "doc-read-aloud-chunk" })
              );
            }
            if (word) {
              // Alternate pulse class name by parity so repeated Locate clicks replay the animation.
              const pulseClass =
                st.pulseId > 0
                  ? st.pulseId % 2 === 1
                    ? " doc-read-aloud-pulse-a"
                    : " doc-read-aloud-pulse-b"
                  : "";
              decos.push(
                word.isAtom
                  ? Decoration.node(word.from, word.to, {
                      class: `doc-read-aloud-word doc-read-aloud-atom${pulseClass}`,
                    })
                  : Decoration.inline(word.from, word.to, {
                      class: `doc-read-aloud-word${pulseClass}`,
                    })
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

export default DocReadAloud;
