import { describe, expect, it } from "vitest";
import { applyAllLintsLocally, applyGrammarSuggestion, type GrammarLint } from "./grammarCheck";

describe("grammarCheck pure helpers", () => {
  it("applies replace, remove, and insertAfter suggestions cleanly", () => {
    const base = "This is an test sentence.";
    const replaceLint: GrammarLint = {
      id: "1",
      start: 8,
      end: 10,
      original: "an",
      category: "grammar",
      message: "Use 'a' before a consonant sound.",
      suggestions: [{ kind: "replace", text: "a", label: "a" }],
    };
    expect(applyGrammarSuggestion(base, replaceLint, replaceLint.suggestions[0])).toBe("This is a test sentence.");

    const removeText = "This is is great.";
    expect(
      applyGrammarSuggestion(removeText, { start: 8, end: 10 }, { kind: "remove", text: "", label: "Remove" })
    ).toBe("This is great.");

    expect(
      applyGrammarSuggestion("Hello world", { start: 5, end: 5 }, { kind: "insertAfter", text: ",", label: "," })
    ).toBe("Hello, world");
  });

  it("applies multiple non-overlapping lints right-to-left without shifting offsets", () => {
    const text = "This is an challe nging problem.";
    const lints: GrammarLint[] = [
      {
        id: "a",
        start: 8,
        end: 10,
        original: "an",
        category: "grammar",
        message: "Use 'a'",
        suggestions: [{ kind: "replace", text: "a", label: "a" }],
      },
      {
        id: "b",
        start: 11,
        end: 23,
        original: "challe nging",
        category: "spelling",
        message: "Did you mean challenging?",
        suggestions: [{ kind: "replace", text: "challenging", label: "challenging" }],
      },
    ];
    expect(applyAllLintsLocally(text, lints)).toBe("This is a challenging problem.");
  });
});
