// utils/docAutoPaginate.ts
//
// Live-editing pagination preview - purely visual (decorations only, never touches document
// content), so it can't desync from the Yjs-synced doc or interfere with autosave/collaboration.
// This is NOT what controls the actual print/PDF output - that's the `@page`/`break-after` CSS
// added alongside page setup, which does real line-accurate pagination natively in Chromium's
// print engine. This extension approximates that at block granularity (a paragraph/heading/list-
// item/image/table never splits mid-block) so the editing view visually matches what printing will
// produce, without attempting to reimplement a text layout engine.
//
// Block-level was a deliberate choice over line-accurate breaking inside a paragraph: measuring
// individual line boxes correctly across every mark/inline-node combination is a much larger and
// more fragile undertaking, and most paragraphs are short enough relative to a page that "the whole
// paragraph moves to the next page" costs at most a few lines of trailing whitespace on the page
// before it.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";
import type { DocMargins } from "./docTypes";
import { DEFAULT_MARGINS, DEFAULT_PAGE, PAGE_GAP_PX, inToPx, pageContentHeightPx, type PageFormat } from "./docPageGeometry";

interface PaginationState {
  // Pages in the live preview (gaps + 1) - shown in the editor header next to the word count.
  pageCount: number;
  // Paper size and orientation - landscape pages are wider and shorter, so they break sooner.
  page: PageFormat;
  // firstTop: page 1's own top margin (inches) when it differs - a letterhead's first sheet usually
  // needs more room than the pages after it (docLetterhead.ts).
  margins: PageMargins;
  // 2 = two-column page (docLayout.ts): the browser's own multicol layout breaks columns and pages
  // (see DocsEditor.tsx's column rules), so this plugin draws no gaps and only counts the pages.
  columns: 1 | 2;
  decorations: DecorationSet;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    docAutoPaginate: {
      setPaginationLayout: (page: PageFormat, margins: PageMargins, columns?: 1 | 2) => ReturnType;
    };
  }
}

export type PageMargins = DocMargins & { firstTop?: number | null };

export const DocAutoPaginatePluginKey = new PluginKey<PaginationState>("docAutoPaginate");

// A gap is everything between the last line of one page and the first line of the next, exactly
// as on paper: the unused rest of the page, its bottom margin, the canvas strip between sheets,
// then the next sheet's top margin. The previous version had only the leftover space plus two
// fixed 20px caps standing in for both margins and painted the leftover as canvas, so when a page
// happened to be nearly full the "break" collapsed to a hairline and the next page's text started
// 20px below its edge.
interface GapParts {
  pageEnd: number; // leftover space + bottom margin (white)
  canvas: number;
  pageStart: number; // next page's top margin (white)
}

function gapParts(spaceLeftPx: number, margins: DocMargins): GapParts {
  return { pageEnd: Math.max(0, spaceLeftPx) + inToPx(margins.bottom), canvas: PAGE_GAP_PX, pageStart: inToPx(margins.top) };
}

function gapTotal(parts: GapParts): number {
  return parts.pageEnd + parts.canvas + parts.pageStart;
}

function buildGapWidget(
  pos: number,
  parts: GapParts,
  margins: DocMargins,
  nextMarginTopPx: number,
  collapsedOffsetPx: number,
  extraLeftPx = 0,
  extraRightPx = 0
): HTMLElement {
  const el = document.createElement("div");
  // print:hidden - this is a live-editing-only preview; the actual print/PDF pagination is owned
  // entirely by the @page/break-after CSS and must never be duplicated or fought with here.
  el.className = "doc-page-gap print:hidden";
  el.style.height = `${Math.round(gapTotal(parts))}px`;
  // Cancels the next block's own top margin (whether 1rem default or a custom spaceBefore) so the
  // block starts flush at the new page's top margin.
  el.style.setProperty("--gap-mb", `${-nextMarginTopPx}px`);
  // Reaches past the card's padding (the page margins), any ancestor list/blockquote indent, plus
  // 4px to paint over the card's ring/shadow - see docPageLayout.css.
  el.style.marginLeft = `-${inToPx(margins.left) + 4 + extraLeftPx}px`;
  el.style.marginRight = `-${inToPx(margins.right) + 4 + extraRightPx}px`;
  el.contentEditable = "false";
  for (const [cls, h] of [
    ["doc-page-gap-end", parts.pageEnd],
    ["doc-page-gap-canvas", parts.canvas],
    ["doc-page-gap-start", parts.pageStart],
  ] as const) {
    const part = document.createElement("div");
    part.className = cls;
    part.style.height = `${Math.round(h)}px`;
    el.appendChild(part);
  }
  // Read back by the *next* measurement pass (see existingGapHeightBefore below) to undo this gap's
  // own effect on later blocks' rendered positions - without this, each pass measures a layout that
  // already includes the previous pass's gaps, feeding back into itself and never settling (gaps
  // visibly growing and shrinking in a loop instead of converging).
  el.dataset.pos = String(pos);
  el.dataset.collapsed = String(collapsedOffsetPx);
  return el;
}

function buildTailWidget(height: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "doc-page-tail print:hidden";
  el.style.height = `${height}px`;
  el.contentEditable = "false";
  return el;
}

// Sum of the net vertical shift of every gap widget *currently rendered* at or before `offset`.
// Pre-measures all gaps in one single batch at the start of the pass rather than querying the DOM
// in a loop on every block, eliminating tens of thousands of layout thrashing reflows on large documents.
interface MeasuredGap {
  pos: number;
  shift: number;
}

function measureExistingGaps(view: EditorView): MeasuredGap[] {
  const gaps = view.dom.querySelectorAll<HTMLElement>(".doc-page-gap");
  const list: MeasuredGap[] = [];
  gaps.forEach((el) => {
    const pos = Number(el.dataset.pos);
    if (!Number.isNaN(pos)) {
      const collapsed = Number(el.dataset.collapsed);
      const offsetBeforeGap = Number.isFinite(collapsed)
        ? collapsed
        : -(parseFloat(getComputedStyle(el).marginBottom) || 0);
      const shift = el.getBoundingClientRect().height - offsetBeforeGap;
      list.push({ pos, shift });
    }
  });
  list.sort((a, b) => a.pos - b.pos);
  return list;
}

interface PaginationResult {
  decorations: DecorationSet;
  // A cheap fingerprint (rounded pos+height pairs) of what was just computed - inserting these
  // gap widgets itself changes view.dom's rendered height, which the same ResizeObserver below is
  // watching, so every dispatch would otherwise re-trigger *another* scheduled recompute. Comparing
  // against this before dispatching stops that at "one harmless extra pass" instead of a
  // dispatch-triggers-observer-triggers-dispatch loop - the second pass recomputes an identical
  // signature (nodeDOM only ever resolves real content nodes, never these widgets themselves, so
  // the breaks it finds don't change once the layout has settled) and is simply dropped.
  signature: string;
}

type PMNode = import("@tiptap/pm/model").Node;

const SPLITTABLE_CONTAINERS = new Set(["bulletList", "orderedList", "taskList", "blockquote"]);

export interface FlowBlock {
  node: PMNode;
  /** Document offset of `node` (the DOM element measured for height). */
  domOffset: number;
  /** Document offset where a page-break gap BEFORE this block should be inserted. For the first
   *  child of a splittable container (list/blockquote), this is the container's own offset so the
   *  gap lands before the container instead of leaving an empty shell on the previous page. */
  breakOffset: number;
  /** Offset of the DOM element immediately following `breakOffset` (for margin-top & indent). */
  breakDomOffset: number;
  /** Ancestor container offsets that close right after this block (for bottom margin/padding). */
  trailingContainerOffsets: number[];
  /** Keeps a list item's opening paragraph glued to the first item of its nested sublist. */
  forceKeepWithNext?: boolean;
}

// Flattens top-level lists and blockquotes into their individual flow items so a 5-stage numbered
// list or long bullet list splits cleanly between items across pages instead of pushing the entire
// list onto the next page and leaving a large blank hole above it.
export function collectFlowBlocks(doc: PMNode): FlowBlock[] {
  const blocks: FlowBlock[] = [];

  const collectContainer = (
    container: PMNode,
    containerOffset: number,
    inheritedBreakOffset: number,
    inheritedBreakDomOffset: number,
    inheritedTrailing: number[]
  ) => {
    container.forEach((child, relOffset, idx) => {
      const childOffset = containerOffset + 1 + relOffset;
      const isFirst = idx === 0;
      const isLast = idx === container.childCount - 1;
      const childBreakOffset = isFirst ? inheritedBreakOffset : childOffset;
      const childBreakDomOffset = isFirst ? inheritedBreakDomOffset : childOffset;
      const childTrailing = isLast ? [...inheritedTrailing, containerOffset] : [];

      if (child.type.name === "listItem" && child.childCount > 1) {
        // Multi-block list item (e.g. a stage heading + nested bullet list): split cleanly inside
        // its nested list while keeping its lead paragraph together with its first nested item and
        // ensuring a break before the lead paragraph moves the entire <li> (with its marker).
        child.forEach((inner, innerRel, innerIdx) => {
          const innerOffset = childOffset + 1 + innerRel;
          const innerFirst = innerIdx === 0;
          const innerLast = innerIdx === child.childCount - 1;
          const innerBreakOffset = innerFirst ? childBreakOffset : innerOffset;
          const innerBreakDomOffset = innerFirst ? childBreakDomOffset : innerOffset;
          const innerTrailing = innerLast ? [...childTrailing, childOffset] : [];

          if (SPLITTABLE_CONTAINERS.has(inner.type.name) && inner.childCount > 0) {
            collectContainer(inner, innerOffset, innerBreakOffset, innerBreakDomOffset, innerTrailing);
          } else {
            blocks.push({
              node: inner,
              domOffset: innerOffset,
              breakOffset: innerBreakOffset,
              breakDomOffset: innerBreakDomOffset,
              trailingContainerOffsets: innerTrailing,
              forceKeepWithNext: innerFirst && child.childCount > 1,
            });
          }
        });
      } else if (SPLITTABLE_CONTAINERS.has(child.type.name) && child.childCount > 0) {
        collectContainer(child, childOffset, childBreakOffset, childBreakDomOffset, childTrailing);
      } else {
        blocks.push({
          node: child,
          domOffset: childOffset,
          breakOffset: childBreakOffset,
          breakDomOffset: childBreakDomOffset,
          trailingContainerOffsets: childTrailing,
        });
      }
    });
  };

  doc.forEach((node, offset) => {
    if (SPLITTABLE_CONTAINERS.has(node.type.name) && node.childCount > 0) {
      collectContainer(node, offset, offset, offset, []);
    } else {
      blocks.push({
        node,
        domOffset: offset,
        breakOffset: offset,
        breakDomOffset: offset,
        trailingContainerOffsets: [],
      });
    }
  });

  return blocks;
}

function keepsWithNext(block: PMNode, next: PMNode): boolean {
  if (block.type.name === "heading") return true;
  if (block.type.name === "caption" && block.attrs.kind === "table") return next.type.name === "table";
  // A table captioned underneath (theses often do) keeps its caption on its page.
  if (block.type.name === "table" && next.type.name === "caption") return true;
  if (next.type.name === "caption" && next.attrs.kind === "figure") {
    let hasImage = false;
    block.descendants((n) => {
      if (n.type.name === "image") hasImage = true;
      return !hasImage;
    });
    return hasImage;
  }
  return false;
}

// One O(n) pass over top-level blocks, reading each one's already-rendered layout - no block is
// measured more than once, and no mid-pass re-measurement is needed, since every decoration this
// produces only adds vertical space *after* the point it's measuring (so earlier measurements in
// the same pass are never invalidated by a later decoration).
// Distance from one page's text area to the next in the two-column view: the text height plus the
// bottom margin, the canvas strip and the next top margin - the multicol row gap.
export function columnRowGapPx(margins: DocMargins): number {
  return inToPx(margins.bottom + margins.top) + PAGE_GAP_PX;
}

// The page (1-based) a top-level block at `top` px below the editor's top lands on, in the
// two-column view.
function columnPageAt(top: number, page: PageFormat, margins: DocMargins): number {
  const pitch = pageContentHeightPx(page, margins) + columnRowGapPx(margins);
  return Math.max(1, Math.floor((top + 0.5) / pitch) + 1);
}

function columnPageCount(view: EditorView, page: PageFormat, margins: DocMargins): number {
  const content = pageContentHeightPx(page, margins);
  const gap = columnRowGapPx(margins);
  return Math.max(1, Math.round((view.dom.getBoundingClientRect().height + gap) / (content + gap)));
}

function computeDecorations(view: EditorView, page: PageFormat, margins: PageMargins, columns: 1 | 2): PaginationResult & { pageCount?: number } {
  const { state } = view;
  if (columns === 2) {
    // A page break is a forced column break (docLayout.css); one in the left column gets a second
    // break right after it, so what follows starts the next page, not the right-hand column.
    const decorations: Decoration[] = [];
    const breaks: number[] = [];
    const box = view.dom.getBoundingClientRect();
    state.doc.forEach((node, offset) => {
      if (node.type.name !== "pageBreak") return;
      const dom = view.nodeDOM(offset);
      if (!(dom instanceof HTMLElement)) return;
      if (dom.getBoundingClientRect().left - box.left < box.width / 3) {
        const pos = offset + node.nodeSize;
        decorations.push(
          Decoration.widget(
            pos,
            () => {
              const el = document.createElement("div");
              el.className = "doc-col-break";
              el.contentEditable = "false";
              return el;
            },
            { side: -1, key: `colbreak:${pos}`, ignoreSelection: true }
          )
        );
        breaks.push(pos);
      }
    });
    const pageCount = columnPageCount(view, page, margins);
    return {
      decorations: DecorationSet.create(state.doc, decorations),
      pageCount,
      signature: `cols:${page.size}-${page.orientation}:${margins.top},${margins.right},${margins.bottom},${margins.left}|${pageCount}|${breaks.join(",")}`,
    };
  }

  if (!view.dom.isConnected || view.dom.offsetHeight === 0) {
    return { decorations: DecorationSet.empty, pageCount: 1, signature: "disconnected" };
  }

  const contentHeight = pageContentHeightPx(page, margins);
  // Page 1 is shorter by however much deeper its own top margin is.
  const firstExtra = typeof margins.firstTop === "number" ? inToPx(margins.firstTop - margins.top) : 0;
  let pageIndex = 0;
  const pageHeight = () => contentHeight - (pageIndex === 0 ? firstExtra : 0);
  const containerRect = view.dom.getBoundingClientRect();
  const containerTop = containerRect.top;
  const zoomScale = containerRect.width > 0 && view.dom.offsetWidth > 0 ? containerRect.width / view.dom.offsetWidth : 1;
  const containerCs = getComputedStyle(view.dom);
  const containerContentLeft =
    containerRect.left + ((parseFloat(containerCs.borderLeftWidth) || 0) + (parseFloat(containerCs.paddingLeft) || 0)) * zoomScale;
  const containerContentRight =
    containerRect.right - ((parseFloat(containerCs.borderRightWidth) || 0) + (parseFloat(containerCs.paddingRight) || 0)) * zoomScale;
  const decorations: Decoration[] = [];
  const signatureParts: string[] = [];
  let pageTop = 0;

  const addGap = (
    pos: number,
    side: -1 | 1,
    spaceLeft: number,
    nextMarginTopPx: number,
    collapsedOffsetPx: number,
    extraLeftPx = 0,
    extraRightPx = 0
  ) => {
    const parts = gapParts(spaceLeft, margins);
    const rounded = Math.round(gapTotal(parts));
    const mbRounded = Math.round(nextMarginTopPx * 10) / 10;
    const xlRounded = Math.round(extraLeftPx);
    const xrRounded = Math.round(extraRightPx);
    // ProseMirror reuses a widget's DOM while its key is unchanged, so the key holds every value the
    // DOM is built from - a top-margin or nesting-indent change can leave the total height identical
    // and the old widget would otherwise stay on screen.
    decorations.push(
      Decoration.widget(
        pos,
        () => buildGapWidget(pos, parts, margins, nextMarginTopPx, collapsedOffsetPx, extraLeftPx, extraRightPx),
        {
          side,
          key: `gap:${pos}:${Math.round(parts.pageEnd)}:${parts.pageStart}:${margins.left}:${margins.right}:${mbRounded}:${xlRounded}:${xrRounded}`,
          ignoreSelection: true,
        }
      )
    );
    signatureParts.push(`${pos}:${rounded}:${mbRounded}:${xlRounded}:${xrRounded}`);
  };
  // Bottom of the previous block - a page's leftover space runs from there, not from the next
  // block's top, because the block spacing between them doesn't belong to either page (the gap
  // cancels the next block's top margin in docPageLayout.css). That keeps every sheet exactly
  // pageHeight tall, so page k starts at k * (pageHeight + PAGE_GAP_PX) - DocRuler.tsx's vertical
  // ruler relies on it.
  let lastBottom = 0;
  let pageStartPending = false;
  // Tracks the start of a chained keep-with-next run (e.g. Heading 2 -> Heading 3 -> Screenshot,
  // or a list item's title -> its first nested bullet) so a heading never ends up orphaned above
  // half a page of empty whitespace when what follows moves to the next sheet.
  let keepRunStart: {
    offset: number;
    top: number;
    bottomBefore: number;
    marginTopPx: number;
    extraLeftPx: number;
    extraRightPx: number;
  } | null = null;
  let prevBlock: FlowBlock | null = null;

  // Pre-measure all currently rendered gaps once at the start of this pass:
  // single DOM query batch, no O(N*G) layout thrashing.
  const existingGaps = measureExistingGaps(view);
  let gapIdx = 0;
  let alreadyShifted = 0;
  // Cache computed margins per (tagName + className) for blocks without inline margin overrides,
  // avoiding 1,000+ redundant getComputedStyle() calls on long 80+ page documents.
  const defaultMarginCache = new Map<string, { top: number; bottom: number }>();
  const parentInsetCache = new Map<HTMLElement, { left: number; right: number }>();

  const getMargins = (el: HTMLElement, forceRead: boolean): { top: number; bottom: number } => {
    const isTopLevel = el.parentElement === view.dom;
    const hasInlineMargin = Boolean(el.style.marginTop || el.style.marginBottom || el.style.margin);
    // Only cache direct children of .ProseMirror (uniform top-level block rhythm). Nested elements
    // inside lists/blockquotes (e.g. `li > p`, `ol > li > ul`) have context-dependent Typography
    // margins and must never reuse a top-level element's cached margin - passing a top-level 16px
    // margin onto a nested 0px element sets --gap-mb: -16px and causes a 16px oscillation loop.
    if (!isTopLevel || hasInlineMargin || forceRead) {
      const cs = getComputedStyle(el);
      return {
        top: Math.max(0, parseFloat(cs.marginTop) || 0),
        bottom: Math.max(0, parseFloat(cs.marginBottom) || 0),
      };
    }
    const cacheKey = `${el.tagName}|${el.className}`;
    let cached = defaultMarginCache.get(cacheKey);
    if (!cached) {
      const cs = getComputedStyle(el);
      cached = {
        top: Math.max(0, parseFloat(cs.marginTop) || 0),
        bottom: Math.max(0, parseFloat(cs.marginBottom) || 0),
      };
      defaultMarginCache.set(cacheKey, cached);
    }
    return cached;
  };

  const getParentInset = (breakDom: HTMLElement): { left: number; right: number } => {
    const parentEl = breakDom.parentElement;
    if (!parentEl || parentEl === view.dom) return { left: 0, right: 0 };
    let cached = parentInsetCache.get(parentEl);
    if (!cached) {
      const pRect = parentEl.getBoundingClientRect();
      const pCs = getComputedStyle(parentEl);
      const pContentLeft =
        pRect.left + ((parseFloat(pCs.borderLeftWidth) || 0) + (parseFloat(pCs.paddingLeft) || 0)) * zoomScale;
      const pContentRight =
        pRect.right - ((parseFloat(pCs.borderRightWidth) || 0) + (parseFloat(pCs.paddingRight) || 0)) * zoomScale;
      cached = {
        left: Math.max(0, (pContentLeft - containerContentLeft) / zoomScale),
        right: Math.max(0, (containerContentRight - pContentRight) / zoomScale),
      };
      parentInsetCache.set(parentEl, cached);
    }
    return cached;
  };

  const flowBlocks = collectFlowBlocks(state.doc);
  for (const block of flowBlocks) {
    const { node, domOffset, breakOffset, breakDomOffset, trailingContainerOffsets } = block;
    // view.nodeDOM (not raw DOM child indexing) - this extension's own previously-inserted gap
    // widgets are themselves extra DOM siblings that don't correspond to any doc node,
    // which would desync a plain positional index; nodeDOM resolves correctly regardless.
    const dom = view.nodeDOM(domOffset);
    if (!(dom instanceof HTMLElement)) continue;
    const breakDomRaw = breakDomOffset === domOffset ? dom : view.nodeDOM(breakDomOffset);
    const breakDom = breakDomRaw instanceof HTMLElement ? breakDomRaw : dom;

    // Advance our pointer through existingGaps in O(1) amortized time
    while (gapIdx < existingGaps.length && existingGaps[gapIdx].pos <= domOffset) {
      alreadyShifted += existingGaps[gapIdx].shift;
      gapIdx++;
    }

    const rect = dom.getBoundingClientRect();
    const breakRect = breakDom === dom ? rect : breakDom.getBoundingClientRect();
    const { bottom: marginBottomPx } = getMargins(dom, domOffset === 0);
    const { top: marginTopPx } = breakDom === dom ? getMargins(dom, domOffset === 0) : getMargins(breakDom, breakDomOffset === 0);
    const { left: extraLeftPx, right: extraRightPx } = getParentInset(breakDom);

    const top = Math.min(rect.top, breakRect.top) - containerTop - alreadyShifted;
    // Including any bottom margin the block (or closing ancestor list/blockquote) keeps - the next
    // thing starts after it, so it belongs to this page.
    let bottom = rect.bottom + marginBottomPx - containerTop - alreadyShifted;
    for (const cOff of trailingContainerOffsets) {
      const cDom = view.nodeDOM(cOff);
      if (cDom instanceof HTMLElement) {
        const cRect = cDom.getBoundingClientRect();
        const { bottom: cMarginBottom } = getMargins(cDom, cOff === 0);
        bottom = Math.max(bottom, cRect.bottom + cMarginBottom - containerTop - alreadyShifted);
      }
    }

    if (pageStartPending) {
      pageTop = top;
      pageStartPending = false;
    }

    if (node.type.name === "pageBreak") {
      // A manual break always starts a fresh page immediately after it, regardless of how much
      // room was left - composes with automatic breaks the same way a real page break would. The
      // new page begins at the next block's top.
      addGap(domOffset + node.nodeSize, 1, pageTop + pageHeight() - bottom, 16, 16);
      pageIndex++;
      pageTop = bottom;
      pageStartPending = true;
      keepRunStart = null;
      prevBlock = null; // nothing keeps with a block across a manual break
      lastBottom = bottom;
      continue;
    }

    const linkedToPrev = prevBlock !== null && (Boolean(prevBlock.forceKeepWithNext) || keepsWithNext(prevBlock.node, node));
    const overflowsPage = bottom - pageTop > pageHeight();
    const tallerThanWholePage = bottom - top > pageHeight();
    // A block taller than an entire page (a huge image, a long table) has nowhere better to go -
    // it just overflows that one page rather than triggering an endless string of empty pages.
    // `top > pageTop` guards the degenerate case of a block that's *already* at the top of the
    // current page but still overflows - moving it "to the next page" would just repeat forever.
    if (overflowsPage && !tallerThanWholePage && top > pageTop) {
      // Chained keep-with-next (Word / Google Docs / LaTeX): a heading or heading chain
      // (H2 -> H3 -> figure/paragraph) or list item header -> first sub-bullet never stays orphaned
      // at the bottom of a page when moving the whole run fits on the next sheet.
      if (
        linkedToPrev &&
        keepRunStart &&
        keepRunStart.top > pageTop + 4 &&
        bottom - keepRunStart.top <= pageHeight()
      ) {
        addGap(
          keepRunStart.offset,
          -1,
          pageTop + pageHeight() - keepRunStart.bottomBefore,
          keepRunStart.marginTopPx,
          Math.max(0, keepRunStart.top - keepRunStart.bottomBefore),
          keepRunStart.extraLeftPx,
          keepRunStart.extraRightPx
        );
        pageIndex++;
        pageTop = keepRunStart.top;
      } else {
        addGap(breakOffset, -1, pageTop + pageHeight() - lastBottom, marginTopPx, Math.max(0, top - lastBottom), extraLeftPx, extraRightPx);
        pageIndex++;
        pageTop = top;
        keepRunStart = { offset: breakOffset, top, bottomBefore: lastBottom, marginTopPx, extraLeftPx, extraRightPx };
      }
    } else if (!linkedToPrev) {
      keepRunStart = { offset: breakOffset, top, bottomBefore: lastBottom, marginTopPx, extraLeftPx, extraRightPx };
    }
    prevBlock = block;
    lastBottom = bottom;
  }

  // Fills the last page out to full height, so the document ends on a whole sheet the way it will
  // print rather than wherever the text stops.
  const tail = Math.round(pageTop + pageHeight() - lastBottom);
  if (tail > 0) {
    decorations.push(
      Decoration.widget(state.doc.content.size, () => buildTailWidget(tail), { side: 1, key: `tail:${tail}`, ignoreSelection: true })
    );
    signatureParts.push(`tail:${tail}`);
  }

  // Layout is part of the signature: gap widgets carry the side margins, so a margin change must
  // redraw them even when every break lands in the same place.
  const layout = `${page.size}-${page.orientation}:${margins.top},${margins.right},${margins.bottom},${margins.left},${margins.firstTop ?? ""}`;
  const pageCount = pageIndex + 1;
  return { decorations: DecorationSet.create(state.doc, decorations), pageCount, signature: `${layout}|${signatureParts.join("|")}` };
}

const DocAutoPaginate = Extension.create({
  name: "docAutoPaginate",

  addCommands() {
    return {
      setPaginationLayout:
        (page: PageFormat, margins: PageMargins, columns: 1 | 2 = 1) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(DocAutoPaginatePluginKey, { page, margins, columns, force: true }));
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<PaginationState>({
        key: DocAutoPaginatePluginKey,
        state: {
          init: (): PaginationState => ({ page: DEFAULT_PAGE, margins: DEFAULT_MARGINS, columns: 1, decorations: DecorationSet.empty, pageCount: 1 }),
          apply(tr, prev) {
            const meta = tr.getMeta(DocAutoPaginatePluginKey) as (Partial<PaginationState> & { force?: boolean }) | undefined;
            if (meta?.page) return { ...prev, page: meta.page, margins: meta.margins ?? prev.margins, columns: meta.columns ?? prev.columns };
            if (meta?.decorations)
              return {
                ...prev,
                decorations: meta.decorations,
                pageCount: meta.pageCount ?? meta.decorations.find(undefined, undefined, (spec) => String(spec.key ?? "").startsWith("gap:")).length + 1,
              };
            if (tr.docChanged) return { ...prev, decorations: prev.decorations.map(tr.mapping, tr.doc) };
            return prev;
          },
        },
        props: {
          decorations(state) {
            return DocAutoPaginatePluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
        view(editorView) {
          let frame: number | null = null;
          let debounceTimer: number | null = null;
          let lastSignature = "";
          let consecutivePasses = 0;
          // Remembers signatures already dispatched since the last real doc/layout/width change so
          // a 2-cycle (A -> B -> A) can never loop infinitely even on sub-pixel boundary cases.
          let seenSignatures = new Set<string>();
          let lastObservedWidth = editorView.dom.clientWidth;
          let ignoreResizeUntil = 0;

          const resetCycleGuard = () => {
            consecutivePasses = 0;
            seenSignatures = new Set<string>();
          };

          const runRecomputeNow = () => {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
              frame = null;
              const st = DocAutoPaginatePluginKey.getState(editorView.state);
              const result = computeDecorations(editorView, st?.page ?? DEFAULT_PAGE, st?.margins ?? DEFAULT_MARGINS, st?.columns ?? 1);
              if (result.signature === lastSignature || seenSignatures.has(result.signature)) {
                consecutivePasses = 0;
                return;
              }
              lastSignature = result.signature;
              seenSignatures.add(result.signature);
              // Suppress self-induced ResizeObserver callbacks caused by our own gap widgets
              // changing editorView.dom's height (otherwise ResizeObserver would reset our guard).
              ignoreResizeUntil = performance.now() + 250;
              editorView.dispatch(
                editorView.state.tr.setMeta(DocAutoPaginatePluginKey, {
                  decorations: result.decorations,
                  pageCount: result.pageCount,
                })
              );
              consecutivePasses++;
              // Check settled layout once more, capped strictly at 2 passes.
              if (consecutivePasses < 2) {
                const isLargeDoc = editorView.state.doc.childCount > 120;
                scheduleRecompute(false, isLargeDoc);
              }
            });
          };

          const scheduleRecompute = (resetPasses = true, debounced = false) => {
            if (resetPasses) resetCycleGuard();
            if (debounced) {
              if (debounceTimer !== null) window.clearTimeout(debounceTimer);
              const delayMs = editorView.state.doc.childCount > 120 ? 180 : 55;
              debounceTimer = window.setTimeout(() => {
                debounceTimer = null;
                runRecomputeNow();
              }, delayMs);
              return;
            }
            if (debounceTimer !== null) {
              window.clearTimeout(debounceTimer);
              debounceTimer = null;
            }
            runRecomputeNow();
          };

          const observer = new ResizeObserver(() => {
            const width = editorView.dom.clientWidth;
            const widthChanged = Math.abs(width - lastObservedWidth) >= 1;
            lastObservedWidth = width;
            // Ignore height-only resize events fired right after our own gap dispatch.
            if (!widthChanged && performance.now() < ignoreResizeUntil) return;
            scheduleRecompute(widthChanged, true);
          });
          observer.observe(editorView.dom);

          // Always run initial pagination pass on mount so gaps appear as soon as the document opens
          scheduleRecompute(true, false);

          return {
            update(view, prevState) {
              const prev = DocAutoPaginatePluginKey.getState(prevState);
              const next = DocAutoPaginatePluginKey.getState(view.state);
              const meta = view.state.tr.getMeta(DocAutoPaginatePluginKey) as { force?: boolean } | undefined;
              if (meta?.force || prev?.page !== next?.page || prev?.margins !== next?.margins || prev?.columns !== next?.columns) {
                scheduleRecompute(true, false);
              } else if (!prevState.doc.eq(view.state.doc)) {
                // Coalesce rapid keystrokes on long multi-page documents so typing stays 60fps.
                scheduleRecompute(true, true);
              }
            },
            destroy() {
              observer.disconnect();
              if (debounceTimer !== null) window.clearTimeout(debounceTimer);
              if (frame !== null) cancelAnimationFrame(frame);
            },
          };
        },
      }),
    ];
  },
});

export default DocAutoPaginate;

export function getPaginationPageCount(state: import("@tiptap/pm/state").EditorState): number {
  return DocAutoPaginatePluginKey.getState(state)?.pageCount ?? 1;
}

// The page (1-based) that the top-level block containing `pos` starts on, in the live view - what
// the table of contents prints. Single column: one page per gap widget before it. Two columns: from
// the block's rendered position in the multicol rows.
export function pageAtPos(view: EditorView, pos: number): number {
  const clamped = Math.min(Math.max(0, pos), view.state.doc.content.size);
  const $pos = view.state.doc.resolve(clamped);
  const top = $pos.depth >= 1 ? $pos.before(1) : clamped;
  const st = DocAutoPaginatePluginKey.getState(view.state);
  if (st?.columns === 2) {
    const dom = view.nodeDOM(top);
    if (!(dom instanceof HTMLElement)) return 1;
    return columnPageAt(dom.getBoundingClientRect().top - view.dom.getBoundingClientRect().top, st.page, st.margins);
  }
  let page = 1;
  view.dom.querySelectorAll<HTMLElement>(".doc-page-gap").forEach((gap) => {
    const gapPos = Number(gap.dataset.pos);
    if (!Number.isNaN(gapPos) && gapPos <= clamped) page++;
  });
  return page;
}
