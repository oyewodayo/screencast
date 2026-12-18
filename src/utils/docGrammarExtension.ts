// utils/docGrammarExtension.ts
//
// Non-destructive ProseMirror decoration plugin for live Harper grammar, spelling, and style
// underlines inside Briefcast Docs. Never modifies Y.Doc content or undo history; decorations
// map cleanly through edits and open a Grammarly-style popover when clicked.
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { GrammarLint } from "./grammarCheck";

export interface DocGrammarLint extends GrammarLint {
  /** ProseMirror document positions for the underlined range. */
  from: number;
  to: number;
}

export interface DocGrammarClickDetail {
  lint: DocGrammarLint;
  anchor: DOMRect;
}

export const DOC_GRAMMAR_CLICK_EVENT = "briefcast:doc-grammar-click";

type GrammarMeta =
  | { kind: "set"; lints: DocGrammarLint[] }
  | { kind: "clear" };

export const docGrammarPluginKey = new PluginKey<DocGrammarLint[]>("docGrammar");

export function getDocGrammarLints(state: EditorState): DocGrammarLint[] {
  return docGrammarPluginKey.getState(state) ?? [];
}

export function setDocGrammarLints(editor: Editor | null, lints: DocGrammarLint[]): void {
  if (!editor || editor.isDestroyed) return;
  const meta: GrammarMeta = lints.length === 0 ? { kind: "clear" } : { kind: "set", lints };
  editor.view.dispatch(editor.state.tr.setMeta(docGrammarPluginKey, meta));
}

const DocGrammar = Extension.create({
  name: "docGrammar",

  addProseMirrorPlugins() {
    return [
      new Plugin<DocGrammarLint[]>({
        key: docGrammarPluginKey,
        state: {
          init: () => [],
          apply(tr, prev) {
            const meta = tr.getMeta(docGrammarPluginKey) as GrammarMeta | undefined;
            if (meta?.kind === "clear") return [];
            if (meta?.kind === "set") return meta.lints;
            if (!tr.docChanged || prev.length === 0) return prev;
            const maxPos = tr.doc.content.size;
            const mapped: DocGrammarLint[] = [];
            for (const lint of prev) {
              const from = tr.mapping.map(lint.from, 1);
              const to = tr.mapping.map(lint.to, -1);
              if (from >= 0 && to > from && to <= maxPos) {
                // Drop any lint whose underlined text was edited directly until re-checked.
                const currentText = tr.doc.textBetween(from, to, "\n", "\uFFFC");
                if (currentText === lint.original) {
                  mapped.push({ ...lint, from, to });
                }
              }
            }
            return mapped;
          },
        },
        props: {
          decorations(state) {
            const lints = docGrammarPluginKey.getState(state);
            if (!lints || lints.length === 0) return DecorationSet.empty;
            const maxPos = state.doc.content.size;
            const decos: Decoration[] = [];
            for (const lint of lints) {
              if (lint.from < 0 || lint.to <= lint.from || lint.to > maxPos) continue;
              decos.push(
                Decoration.inline(lint.from, lint.to, {
                  class: `doc-grammar-lint doc-grammar-${lint.category}`,
                  "data-grammar-id": lint.id,
                  title: lint.message,
                })
              );
            }
            return DecorationSet.create(state.doc, decos);
          },
          handleClick(view, _pos, event) {
            const target = event.target as HTMLElement | null;
            const span = target?.closest?.<HTMLElement>("[data-grammar-id]");
            if (!span) return false;
            const id = span.getAttribute("data-grammar-id");
            if (!id) return false;
            const lints = docGrammarPluginKey.getState(view.state) ?? [];
            const lint = lints.find((l) => l.id === id);
            if (!lint) return false;
            const detail: DocGrammarClickDetail = {
              lint,
              anchor: span.getBoundingClientRect(),
            };
            view.dom.dispatchEvent(new CustomEvent(DOC_GRAMMAR_CLICK_EVENT, { detail }));
            return false;
          },
        },
      }),
    ];
  },
});

export default DocGrammar;
