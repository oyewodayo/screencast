// utils/docSchemaExtensions.ts
//
// The schema-relevant subset of DocsEditor.tsx's Tiptap extensions - i.e. everything that
// contributes a node or mark type, excluding Collaboration (binds to a Y.Doc, doesn't touch the
// schema), Placeholder (a decoration-only extension), and the doc-image-paste extension (a
// ProseMirror plugin, not a schema contribution). Pulled out into its own file so DocsEditor.tsx's
// live editor and docxImport.ts's headless schema builder (see its own header comment) can never
// silently drift apart - both call this function rather than each keeping their own copy of the
// list, which would otherwise be an easy thing to update in one place and forget in the other.
import type { AnyExtension } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Image, { ImageOptions } from "@tiptap/extension-image";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import TextAlign from "@tiptap/extension-text-align";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import FontFamily from "@tiptap/extension-font-family";
import Highlight from "@tiptap/extension-highlight";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { createLowlight, common } from "lowlight";
import DocImageView from "../components/docs/DocImageView";
import DocCodeBlockView from "../components/docs/DocCodeBlockView";
import { DocImageLayout, docImageAttributeSpecs } from "./docImageLayout";
import FontSize from "./docFontSizeExtension";
import LineSpacing from "./docLineSpacingExtension";
import DocIndent from "./docIndentExtension";
import DocBlockFormat from "./docBlockFormat";
import DocPdfPage from "./docPdfPage";
import DocTextOverrides from "./docTextOverrides";
import CommentMark from "./docCommentMark";
import DocPageBreak from "./docPageBreakExtension";
import DocLink from "./docLinkExtension";
import { MathBlock, MathInline } from "./docMathExtension";
import { Bibliography, Caption, Citation, CrossRef, TableOfContents } from "./docStructureNodes";
import { ShadedTableCell, ShadedTableHeader } from "./docTableCellShading";

// `common` (not `all`) - covers every mainstream language (JS/TS, Python, Rust, Go, JSON, etc.)
// without bundling lowlight's full ~190-grammar set, which this doc editor has no need for.
const lowlight = createLowlight(common);

// Extends CodeBlockLowlight with an optional `theme` attribute ("light" Google-Docs grey by default,
// or "dark" when explicitly toggled by the user) and a React NodeView with language dropdown + copy.
const DocCodeBlock = CodeBlockLowlight.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      theme: {
        default: "light",
        parseHTML: (element: HTMLElement) => (element.getAttribute("data-code-theme") === "dark" ? "dark" : "light"),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.theme === "dark" ? { "data-code-theme": "dark" } : { "data-code-theme": "light" },
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(DocCodeBlockView);
  },
});

// Adds width/height (set by DocImageView.tsx's resize handles) and a NodeView with interactive
// resize/crop/drag-reorder UI on top of the plain Image extension. Only affects live-editor
// rendering - getSchema() (docxImport.ts's headless path) never invokes addNodeView(), since that
// only happens inside a live EditorView, so this is safe to share between both contexts.
//
// No custom renderHTML is needed for width/height: since the NodeView fully owns live rendering,
// the node's own renderHTML() is only ever consulted for getHTML()/copy-paste serialization, not
// live display - Tiptap's default per-attribute behavior (an attribute with no renderHTML is
// emitted as a plain HTML attribute) already produces a valid `<img width height>` for that. The
// only real gap is parseHTML: the default reads it back as a string, so it needs an explicit
// parseHTML converting it to a number.
const DocImage = Image.extend<ImageOptions & { docId: string | null }>({
  addOptions() {
    return {
      ...this.parent?.(),
      docId: null as string | null,
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute("width");
          return value ? parseInt(value, 10) : null;
        },
      },
      height: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute("height");
          return value ? parseInt(value, 10) : null;
        },
      },
      // Layout (in line / break text / wrap / in front / behind), position and look - see
      // docImageLayout.ts.
      ...docImageAttributeSpecs(),
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(DocImageView);
  },
});

// docId is only meaningful for the live editor (DocImageView's crop tool needs it to know which
// doc's assets/ folder to save into) - docxImport.ts's headless schema builder passes none, which
// is harmless since no NodeView ever mounts there.
export function getDocContentExtensions(docId?: string): AnyExtension[] {
  return [
    // Collaboration's own history (Yjs UndoManager) replaces StarterKit's plain history in the
    // live editor - history is irrelevant to a standalone schema, but disabled here too so the
    // node/mark set matches exactly regardless of which context reads this list.
    // codeBlock: false - StarterKit's own plain codeBlock node is replaced by CodeBlockLowlight
    // below (same node name/schema shape, so imported/exported documents are unaffected), which
    // adds per-token syntax highlighting on top.
    StarterKit.configure({ history: false, codeBlock: false }),
    DocCodeBlock.configure({ lowlight }),
    Underline,
    // autolink: true (the extension's own default, restated explicitly here since it matters) -
    // typing or pasting a recognizable URL or email address turns it into a real link on its own,
    // via linkifyjs (bundled with this extension), which recognizes mailto: addresses natively
    // with no extra config. openOnClick stays false regardless - a link should be editable text
    // first, not a navigation trap, while writing. DocLink (not the bare extension) adds the
    // underlineOff attribute - see its own header comment.
    DocLink.configure({ openOnClick: false, autolink: true }),
    // inline: true - images can sit anywhere within a line of text, not just as their own block
    // between paragraphs. Image.extend()'s own group() ("inline" ? 'inline' : 'block') is
    // inherited unchanged from the parent extension via Tiptap's extension-chain resolution, so
    // this single option flip is all that's needed to change the node's schema group.
    DocImage.configure({ inline: true, docId: docId ?? null }),
    // Anchors free (in front of / behind text) pictures to their paragraph; arrow-key nudging.
    DocImageLayout,
    Table.configure({ resizable: true, lastColumnResizable: false, allowTableNodeSelection: true }),
    TableRow,
    // Plain header/cell plus a `background` (cell shading) attribute - see docTableCellShading.ts.
    ShadedTableHeader,
    ShadedTableCell,
    // Checklists (action items, procedures). nested: sub-tasks indent under a task like list items.
    TaskList,
    TaskItem.configure({ nested: true }),
    TextAlign.configure({ types: ["heading", "paragraph", "caption", "tableCell", "tableHeader"] }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    // "Not bold" / "not italic" direct formatting over a style that is (a heading, a caption).
    DocTextOverrides,
    // multicolor: true - without it, Highlight has no `color` attribute at all (a single fixed
    // highlight color, not a picker) - see @tiptap/extension-highlight's own addAttributes().
    Highlight.configure({ multicolor: true }),
    LineSpacing,
    DocIndent,
    // Column spanning, block spacing, first-line indent control, table rule styles.
    DocBlockFormat,
    Subscript,
    Superscript,
    CommentMark,
    DocPageBreak,
    MathInline,
    MathBlock,
    // Captions, cross-references, citations, reference list, table of contents - numbered by
    // docStructure.ts's plugin (added by the editors themselves, since it needs the document's
    // reference library).
    Caption,
    CrossRef,
    Citation,
    Bibliography,
    TableOfContents,
    // A PDF page kept exactly as printed (PDF import, "Exact pages").
    DocPdfPage,
  ];
}

// The Tailwind arbitrary-variant styling for an `EditorContent` rendering this schema - shared by
// DocsEditor.tsx's live editor and DocVersionHistoryPanel.tsx's read-only version preview, so the
// preview genuinely looks like the same document (headings, code blocks, blockquotes, the empty-
// state placeholder) rather than a second, drifting copy of this string.
export const docProseClassName = [
  "prose prose-sm dark:prose-invert prose-neutral max-w-none",
  "[&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[50vh]",
  // Uniform rhythm between every top-level block (paragraph/heading/list/quote/code) instead of
  // Typography's own per-element-type spacing scale, which is what made the gaps between block
  // types look inconsistent.
  "[&_.ProseMirror>*]:my-0 [&_.ProseMirror>*+*]:mt-4",
  // List items: Typography's default theme still gives <li> its own vertical margin, and the <p>
  // ProseMirror wraps each item's text in inherits paragraph spacing on top of that - unlike the
  // deliberate mt-4 rhythm above (which is *between* blocks), a real gap *within* one list reads as
  // much too loose between items, nothing like Word/Docs' tightly-packed list rendering. Zero both.
  "[&_.ProseMirror_li]:my-0 [&_.ProseMirror_li>p]:my-0 [&_.ProseMirror_img]:my-0",
  // Code blocks are styled by docCodeHighlight.css + DocCodeBlockView.tsx (Google Docs light grey
  // card by default with language dropdown and copy button).
  "[&_.ProseMirror_pre]:w-full [&_.ProseMirror_pre]:box-border",
  // Blockquote: a soft tint behind the existing left-border-and-italic Typography default, so it
  // reads as its own block rather than just indented italic text.
  "[&_.ProseMirror_blockquote]:border-l-2 [&_.ProseMirror_blockquote]:border-neutral-300 dark:[&_.ProseMirror_blockquote]:border-neutral-600 [&_.ProseMirror_blockquote]:pl-3 [&_.ProseMirror_blockquote]:py-0.5 [&_.ProseMirror_blockquote]:not-italic",
  // Empty-doc placeholder ("Start writing…") - @tiptap/extension-placeholder decorates the empty
  // paragraph with `is-editor-empty` + a data-placeholder attribute rather than rendering real
  // text, so this is what actually makes it visible. Harmless on the read-only preview too, since
  // an empty version's paragraph is still marked is-editor-empty regardless of `editable`.
  "[&_.ProseMirror_p.is-editor-empty::before]:content-[attr(data-placeholder)] [&_.ProseMirror_p.is-editor-empty::before]:float-left",
  "[&_.ProseMirror_p.is-editor-empty::before]:h-0 [&_.ProseMirror_p.is-editor-empty::before]:pointer-events-none",
  "[&_.ProseMirror_p.is-editor-empty::before]:text-neutral-400 dark:[&_.ProseMirror_p.is-editor-empty::before]:text-neutral-500",
  // Image selection/resize/crop/reorder styling lives entirely inside DocImageView.tsx (a custom
  // NodeView), driven by the `selected` prop Tiptap passes it directly - not global CSS, since
  // ProseMirror-selectednode lands on the NodeView's own wrapper element rather than the raw
  // <img> once a NodeView owns it.
  //
  // Manual page break (docPageBreakExtension.ts): on screen just a small "Page break" tag where the
  // page ends - in the live editor docAutoPaginate.ts already draws the new page right after it, so
  // the old full-width dashed rule on top of that gap said the same thing twice. The tag is the
  // handle for selecting (click it, then Delete) the break and turns blue while selected. On print
  // the tag disappears and `break-after: page` (plus the older `page-break-after`) forces the new
  // page in the printed/PDF output.
  "[&_[data-page-break]]:relative [&_[data-page-break]]:h-6 [&_[data-page-break]]:my-1 [&_[data-page-break]]:flex [&_[data-page-break]]:items-center [&_[data-page-break]]:justify-center",
  "[&_[data-page-break]::after]:content-['Page_break'] [&_[data-page-break]::after]:px-2 [&_[data-page-break]::after]:py-0.5 [&_[data-page-break]::after]:rounded-full",
  "[&_[data-page-break]::after]:border [&_[data-page-break]::after]:border-neutral-200 dark:[&_[data-page-break]::after]:border-neutral-700 [&_[data-page-break]::after]:bg-neutral-50 dark:[&_[data-page-break]::after]:bg-neutral-800",
  "[&_[data-page-break]::after]:text-[10px] [&_[data-page-break]::after]:font-medium [&_[data-page-break]::after]:uppercase [&_[data-page-break]::after]:tracking-wide [&_[data-page-break]::after]:text-neutral-400",
  "[&_[data-page-break].ProseMirror-selectednode::after]:border-blue-500 [&_[data-page-break].ProseMirror-selectednode::after]:text-blue-600 [&_[data-page-break].ProseMirror-selectednode]:outline-none",
  "print:[&_[data-page-break]]:[break-after:page] print:[&_[data-page-break]]:[page-break-after:always] print:[&_[data-page-break]]:h-0 print:[&_[data-page-break]]:my-0 print:[&_[data-page-break]::after]:hidden",
  "[&_.tableWrapper]:overflow-x-auto [&_.tableWrapper]:w-full [&_.tableWrapper]:my-4 [&_.tableWrapper]:pb-1",
  "[&_.ProseMirror_table]:table-fixed [&_.ProseMirror_table]:border-collapse [&_.ProseMirror_table]:w-full [&_.ProseMirror_table]:min-w-[28rem]",
  "[&_.ProseMirror_th]:relative [&_.ProseMirror_th]:border [&_.ProseMirror_th]:border-neutral-300 dark:[&_.ProseMirror_th]:border-neutral-700 [&_.ProseMirror_th]:px-3 [&_.ProseMirror_th]:py-2 [&_.ProseMirror_th]:align-top",
  "[&_.ProseMirror_td]:relative [&_.ProseMirror_td]:border [&_.ProseMirror_td]:border-neutral-300 dark:[&_.ProseMirror_td]:border-neutral-700 [&_.ProseMirror_td]:px-3 [&_.ProseMirror_td]:py-2 [&_.ProseMirror_td]:align-top",
  "[&_.ProseMirror_th>p]:my-0 [&_.ProseMirror_td>p]:my-0 [&_.ProseMirror_th>*+*]:mt-2 [&_.ProseMirror_td>*+*]:mt-2",
  "[&_.ProseMirror_.selectedCell]:after:content-[''] [&_.ProseMirror_.selectedCell]:after:absolute [&_.ProseMirror_.selectedCell]:after:inset-0 [&_.ProseMirror_.selectedCell]:after:bg-blue-400/20 [&_.ProseMirror_.selectedCell]:after:pointer-events-none",
  "[&_.ProseMirror_.column-resize-handle]:absolute [&_.ProseMirror_.column-resize-handle]:right-[-2px] [&_.ProseMirror_.column-resize-handle]:top-0 [&_.ProseMirror_.column-resize-handle]:bottom-0 [&_.ProseMirror_.column-resize-handle]:w-1 [&_.ProseMirror_.column-resize-handle]:bg-blue-500 [&_.ProseMirror_.column-resize-handle]:pointer-events-none",
  "[&_.ProseMirror.resize-cursor]:cursor-col-resize",
].join(" ");
