import { describe, expect, it } from "vitest";
import { initialCaseState, transformPlainText, transformTextRun } from "./docTextCase";
import { collectFlowBlocks } from "./docAutoPaginate";
import { Schema } from "@tiptap/pm/model";

describe("docTextCase", () => {
  it("converts to lowercase, UPPERCASE, and tOGGLE cASE", () => {
    expect(transformPlainText("Hello WORLD 123", "lower")).toBe("hello world 123");
    expect(transformPlainText("Hello world 123", "upper")).toBe("HELLO WORLD 123");
    expect(transformPlainText("Hello World", "toggle")).toBe("hELLO wORLD");
  });

  it("converts to Sentence case across sentences and styled runs", () => {
    expect(transformPlainText("HELLO WORLD. THIS IS GREAT! REALLY?", "sentence")).toBe(
      "Hello world. This is great! Really?"
    );
    // Across multiple styled inline spans (e.g. plain + bold + italic)
    const state = initialCaseState();
    expect(transformTextRun("HELLO ", "sentence", state)).toBe("Hello ");
    expect(transformTextRun("WORLD. NEXT ", "sentence", state)).toBe("world. Next ");
    expect(transformTextRun("SENTENCE", "sentence", state)).toBe("sentence");
  });

  it("converts to Capitalize Each Word without breaking contractions", () => {
    expect(transformPlainText("don't stop — local-device discovery", "title")).toBe(
      "Don't Stop — Local-Device Discovery"
    );
    const state = initialCaseState();
    expect(transformTextRun("stage 1 — ", "title", state)).toBe("Stage 1 — ");
    expect(transformTextRun("local device", "title", state)).toBe("Local Device");
  });
});

describe("docAutoPaginate collectFlowBlocks", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*" },
      heading: { group: "block", content: "text*" },
      orderedList: { group: "block", content: "listItem+" },
      bulletList: { group: "block", content: "listItem+" },
      listItem: { content: "paragraph block*" },
      blockquote: { group: "block", content: "block+" },
      text: {},
    },
  });

  it("flattens ordered lists with nested bullet lists so stages can flow across pages", () => {
    const doc = schema.node("doc", null, [
      schema.node("heading", null, [schema.text("Development roadmap")]),
      schema.node("paragraph", null, [schema.text("I would implement it in five stages.")]),
      schema.node("orderedList", null, [
        schema.node("listItem", null, [
          schema.node("paragraph", null, [schema.text("Stage 1")]),
          schema.node("bulletList", null, [
            schema.node("listItem", null, [schema.node("paragraph", null, [schema.text("Bullet A")])]),
            schema.node("listItem", null, [schema.node("paragraph", null, [schema.text("Bullet B")])]),
          ]),
        ]),
        schema.node("listItem", null, [
          schema.node("paragraph", null, [schema.text("Stage 2")]),
        ]),
      ]),
    ]);

    const blocks = collectFlowBlocks(doc);
    // Heading, intro paragraph, Stage 1 title, Bullet A, Bullet B, Stage 2
    expect(blocks.map((b) => b.node.textContent)).toEqual([
      "Development roadmap",
      "I would implement it in five stages.",
      "Stage 1",
      "Bullet A",
      "Bullet B",
      "Stage 2",
    ]);

    const olOffset = doc.child(0).nodeSize + doc.child(1).nodeSize;
    // Stage 1 is the first child of <ol>, so breaking before Stage 1 moves <ol> itself (not an empty shell)
    expect(blocks[2].breakOffset).toBe(olOffset);
    expect(blocks[2].forceKeepWithNext).toBe(true);
    // Bullet B breaks right before its own <li> inside nested <ul>
    expect(blocks[4].breakOffset).toBe(blocks[4].domOffset);
    // Stage 2 breaks right before its own <li> inside <ol>
    expect(blocks[5].breakOffset).toBe(blocks[5].domOffset);
    expect(blocks[5].trailingContainerOffsets).toContain(olOffset);
  });
});
