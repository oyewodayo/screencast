import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import { getDocContentExtensions } from "./docSchemaExtensions";
import {
  chunkSpeechText,
  extractDocSpeechChunks,
  extractSelectionSpeechChunks,
  latexToSpeech,
  MAX_CHUNK_CHARS,
  tokenIndexForProgress,
} from "./docReadAloud";

const schema = getSchema(getDocContentExtensions());

describe("latexToSpeech", () => {
  it("converts common LaTeX formulas into readable spoken words", () => {
    expect(latexToSpeech(String.raw`\mathcal{H}_2 \cong \mathbb{C}^2`)).toBe("H 2 isomorphic to C squared");
    expect(latexToSpeech(String.raw`|\psi\rangle = \alpha|0\rangle + \beta|1\rangle`)).toBe(
      "ket psi equals alpha ket 0 + beta ket 1"
    );
    expect(latexToSpeech(String.raw`H = \frac{\hbar\Omega}{2} X`)).toBe("H equals h-bar Omega over 2 X");
  });
});

describe("chunkSpeechText & tokenIndexForProgress", () => {
  it("packs short paragraphs and splits very long passages under MAX_CHUNK_CHARS", () => {
    const longSentence = "This is a sentence about quantum mechanics and open systems. ".repeat(30);
    const chunks = chunkSpeechText(longSentence);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
      expect(c.tokens.length).toBeGreaterThan(0);
    }
  });

  it("advances smoothly across weighted tokens from 0 to 1", () => {
    const [chunk] = chunkSpeechText("Short. Extraordinarily long word here.");
    expect(tokenIndexForProgress(chunk.tokens, 0)).toBe(0);
    expect(tokenIndexForProgress(chunk.tokens, 1)).toBe(chunk.tokens.length - 1);
    const mid = tokenIndexForProgress(chunk.tokens, 0.5);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(chunk.tokens.length);
  });
});

describe("extractDocSpeechChunks & extractSelectionSpeechChunks", () => {
  it("tracks exact ProseMirror positions for words and inline math while skipping code blocks", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.heading.create({ level: 1 }, schema.text("Quantum Notes")),
      schema.nodes.paragraph.create(null, [
        schema.text("State "),
        schema.nodes.mathInline.create({ latex: String.raw`|\psi\rangle` }),
        schema.text(" lives in "),
        schema.nodes.mathInline.create({ latex: String.raw`\mathbb{C}^2` }),
        schema.text("."),
      ]),
      schema.nodes.codeBlock.create(null, schema.text("const ignored = true;")),
      schema.nodes.paragraph.create(null, schema.text("Final paragraph.")),
    ]);

    const chunks = extractDocSpeechChunks(doc, 0);
    const allText = chunks.map((c) => c.text).join(" ");
    expect(allText).toContain("Quantum Notes");
    expect(allText).toContain("State ket psi lives in C squared .");
    expect(allText).not.toContain("const ignored");
    expect(allText).toContain("Final paragraph.");

    // Every word token maps back to the exact ProseMirror slice in the document.
    const allTokens = chunks.flatMap((c) => c.tokens);
    const quantumTok = allTokens.find((t) => t.text === "Quantum")!;
    expect(quantumTok.from).not.toBeNull();
    expect(doc.textBetween(quantumTok.from!, quantumTok.to!)).toBe("Quantum");

    // Inline math tokens are flagged as atoms so ProseMirror uses `Decoration.node`.
    const ketTok = allTokens.find((t) => t.text === "ket psi")!;
    expect(ketTok.isAtom).toBe(true);
    expect(doc.nodeAt(ketTok.from!)?.type.name).toBe("mathInline");

    // Reading from the start of the final paragraph skips earlier headings/paragraphs.
    const lastStart = doc.content.size - doc.lastChild!.nodeSize;
    expect(extractDocSpeechChunks(doc, lastStart).map((c) => c.text)).toEqual(["Final paragraph."]);

    // Selection extraction preserves positions and pronounces inline math cleanly.
    const paraStart = doc.child(0).nodeSize + 1;
    const paraEnd = paraStart + doc.child(1).content.size;
    const selectedChunks = extractSelectionSpeechChunks(doc, paraStart, paraEnd);
    expect(selectedChunks.map((c) => c.text).join(" ")).toContain("ket psi");
    expect(selectedChunks[0].from).toBeGreaterThanOrEqual(paraStart);
    expect(selectedChunks[0].to).toBeLessThanOrEqual(paraEnd);
  });
});
