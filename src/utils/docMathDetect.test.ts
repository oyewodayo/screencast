import { describe, expect, it } from "vitest";
import katex from "katex";
import { getSchema } from "@tiptap/core";
import { Fragment, Slice, type Node as PmNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { DOMParser as XmldomParser } from "@xmldom/xmldom";
import { getDocContentExtensions } from "./docSchemaExtensions";
import { markdownToHtml, textToHtml } from "./docFileImport";
import { docJsonToMarkdown } from "./docMarkdown";
import {
  normalizeDisplayLatex,
  scanLatexInText,
  transformDocMath,
  transformSliceMath,
} from "./docMathDetect";

const schema = getSchema(getDocContentExtensions());

function collectMath(node: PmNode): Array<{ type: "mathInline" | "mathBlock"; latex: string; numbered?: boolean }> {
  const found: Array<{ type: "mathInline" | "mathBlock"; latex: string; numbered?: boolean }> = [];
  node.descendants((child) => {
    if (child.type.name === "mathInline") {
      found.push({ type: "mathInline", latex: child.attrs.latex as string });
    } else if (child.type.name === "mathBlock") {
      found.push({
        type: "mathBlock",
        latex: child.attrs.latex as string,
        numbered: child.attrs.numbered as boolean,
      });
    }
  });
  return found;
}

describe("scanLatexInText", () => {
  it("detects inline and display math from quantum mechanics seminar notes", () => {
    const input = String.raw`A pure single-qubit state is a normalized vector in a 2D complex Hilbert space $\mathcal{H}_2 \cong \mathbb{C}^2$: $$|\psi\rangle = \alpha|0\rangle + \beta|1\rangle, \qquad |\alpha|^2 + |\beta|^2 = 1$$ Removing the global phase lets us parameterize $|\psi\rangle$ by $(\theta, \varphi)$ with $\theta \in [0,\pi]$, $\varphi \in [0,2\pi)$.`;
    const segs = scanLatexInText(input);
    const inlines = segs.filter((s) => s.kind === "inline").map((s) => s.latex);
    const blocks = segs.filter((s) => s.kind === "block").map((s) => s.latex);

    expect(inlines).toEqual([
      String.raw`\mathcal{H}_2 \cong \mathbb{C}^2`,
      String.raw`|\psi\rangle`,
      String.raw`(\theta, \varphi)`,
      String.raw`\theta \in [0,\pi]`,
      String.raw`\varphi \in [0,2\pi)`,
    ]);
    expect(blocks).toEqual([
      String.raw`|\psi\rangle = \alpha|0\rangle + \beta|1\rangle, \qquad |\alpha|^2 + |\beta|^2 = 1`,
    ]);
  });

  it("supports \\(...\\), \\[...\\], and bare LaTeX math environments", () => {
    const input = String.raw`Given \( \alpha + \beta = 1 \), we have \[ H = \frac{\hbar\Omega}{2} X \] and \begin{equation} E = mc^2 \label{eq:einstein} \end{equation}`;
    const segs = scanLatexInText(input);
    expect(segs.filter((s) => s.kind === "inline")).toEqual([
      { kind: "inline", latex: String.raw`\alpha + \beta = 1` },
    ]);
    expect(segs.filter((s) => s.kind === "block")).toEqual([
      { kind: "block", latex: String.raw`H = \frac{\hbar\Omega}{2} X`, numbered: true },
      { kind: "block", latex: "E = mc^2", numbered: true },
    ]);
  });

  it("does not turn currency, price ranges, or shell variables into math", () => {
    const safeCases = [
      "The ticket costs $5 and the snack costs $10.",
      "Save $50-$100 today on annual plans.",
      "Prices range from $5.99 to $19.99 per month.",
      "Revenue grew from $5M to $10M ($20M projected).",
      "Run echo $HOME/$USER in your shell.",
      "Escaped \\$5 and \\$10 stay literal.",
      "A single $50 bill.",
    ];
    for (const line of safeCases) {
      const segs = scanLatexInText(line);
      expect(segs.every((s) => s.kind === "text"), `False positive on: ${line}`).toBe(true);
    }
  });

  it("still detects real math in the same sentence after a currency amount", () => {
    const segs = scanLatexInText("The sensor costs $500 and measures along $Z$ with state $|\\psi\\rangle$.");
    expect(segs.filter((s) => s.kind === "inline").map((s) => s.latex)).toEqual(["Z", "|\\psi\\rangle"]);
    const plain = segs.filter((s) => s.kind === "text").map((s) => s.text).join("");
    expect(plain).toContain("$500");
  });

  it("skips inline backtick code spans while allowing LaTeX double quotes", () => {
    const codeSegs = scanLatexInText("Use `$x^2$` in Markdown to write $x^2$.");
    expect(codeSegs.filter((s) => s.kind === "inline")).toEqual([{ kind: "inline", latex: "x^2" }]);

    const quoteSegs = scanLatexInText("Called ``$X$-basis'' in literature.");
    expect(quoteSegs.filter((s) => s.kind === "inline")).toEqual([{ kind: "inline", latex: "X" }]);
  });
});

describe("normalizeDisplayLatex", () => {
  it("handles starred environments, \\tag, \\label, eqnarray and multline", () => {
    expect(normalizeDisplayLatex(String.raw`\begin{equation*} E = mc^2 \end{equation*}`)).toEqual({
      latex: "E = mc^2",
      numbered: false,
    });
    expect(normalizeDisplayLatex(String.raw`a^2 + b^2 = c^2 \tag{1}`)).toEqual({
      latex: String.raw`a^2 + b^2 = c^2 \tag{1}`,
      numbered: false,
    });
    expect(normalizeDisplayLatex(String.raw`\begin{align} a &= b \\ c &= d \end{align}`)).toEqual({
      latex: String.raw`\begin{align} a &= b \\ c &= d \end{align}`,
      numbered: false,
    });
    expect(normalizeDisplayLatex(String.raw`\begin{eqnarray} a &=& b \end{eqnarray}`)).toEqual({
      latex: "\\begin{aligned}\na &= b\n\\end{aligned}",
      numbered: true,
    });
    expect(normalizeDisplayLatex(String.raw`\begin{multline*} a + b \\ + c \end{multline*}`)).toEqual({
      latex: "\\begin{gathered}\na + b \\\\ + c\n\\end{gathered}",
      numbered: false,
    });
  });
});

describe("markdownToHtml with LaTeX", () => {
  it("preserves matrix row breaks (\\\\) and splits inline $$...$$ out of paragraphs", () => {
    const md = [
      "# 1. Closed-System Qubit Formalism",
      "",
      String.raw`The Pauli matrices are uniquely both **Hermitian** ($\sigma_j = \sigma_j^\dagger$, eigenvalues $\pm 1$) and **unitary** ($\sigma_j^\dagger \sigma_j = I$):`,
      String.raw`$$X = \begin{pmatrix}0 & 1\\ 1 & 0\end{pmatrix}, \qquad Y = \begin{pmatrix}0 & -i\\ i & 0\end{pmatrix}, \qquad Z = \begin{pmatrix}1 & 0\\ 0 & -1\end{pmatrix}$$`,
      String.raw`They satisfy the $\mathfrak{su}(2)$ commutation relations $[X,Y] = 2iZ$.`,
    ].join("\n");

    const html = markdownToHtml(md);
    // Double backslash in pmatrix MUST survive Markdown parsing intact (not collapsed to `\`).
    expect(html).toContain(String.raw`\begin{pmatrix}0 &amp; 1\\ 1 &amp; 0\end{pmatrix}`);
    expect(html).toContain('<div data-math-block=""');
    expect(html).toContain('<span data-math-inline="" data-latex="\\sigma_j = \\sigma_j^\\dagger">');
    expect(html).toContain('<span data-math-inline="" data-latex="[X,Y] = 2iZ">');
    expect(html).toContain("<strong>Hermitian</strong>");
    // No broken `<p><div data-math-block` nesting.
    expect(html).not.toMatch(/<p[^>]*>\s*<div data-math-block/);
  });

  it("protects bra-ket pipes (|) inside GFM Markdown tables", () => {
    const md = [
      "| State | Notation |",
      "| --- | --- |",
      String.raw`| Ground | $|0\rangle$ |`,
      String.raw`| Superposition | $|\psi\rangle = \alpha|0\rangle + \beta|1\rangle$ |`,
    ].join("\n");

    const html = markdownToHtml(md);
    expect(html).toContain("<table>");
    expect(html).toContain('data-latex="|0\\rangle"');
    expect(html).toContain('data-latex="|\\psi\\rangle = \\alpha|0\\rangle + \\beta|1\\rangle"');
    // Still exactly 2 <td> per body row (pipes inside kets didn't split cells).
    const bodyMatch = /<tbody>([\s\S]*?)<\/tbody>/.exec(html);
    expect(bodyMatch).not.toBeNull();
    expect(bodyMatch![1].match(/<td>/g)).toHaveLength(4);
  });

  it("never converts math inside fenced code blocks or inline code spans", () => {
    const md = [
      "Inline code `$x^2$` and real math $x^2$.",
      "",
      "```latex",
      "$$E = mc^2$$",
      "```",
    ].join("\n");

    const html = markdownToHtml(md);
    expect(html).toContain("<code>$x^2$</code>");
    expect(html).toContain('<span data-math-inline="" data-latex="x^2">');
    expect(html).not.toContain('data-math-block=""');
    expect(html).toContain("$$E = mc^2$$");
  });

  it("round-trips Briefcast's own Markdown export (including blockquote equations with \\tag)", () => {
    const md = docJsonToMarkdown({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Energy " }, { type: "mathInline", attrs: { latex: "E=mc^2" } }] },
        { type: "mathBlock", attrs: { latex: "a^2+b^2=c^2", numbered: true } },
        { type: "blockquote", content: [{ type: "mathBlock", attrs: { latex: "y", numbered: true } }] },
      ],
    });
    const html = markdownToHtml(md);
    expect(html).toContain('<span data-math-inline="" data-latex="E=mc^2">');
    // Re-imported `\tag{1}` sets data-numbered="false" to prevent double numbering.
    expect(html).toContain('data-latex="a^2+b^2=c^2 \\tag{1}" data-numbered="false"');
    expect(html).toContain("<blockquote>");
    expect(html).toContain('data-latex="y \\tag{2}" data-numbered="false"');
  });

  it("keeps display math inside headings inline so heading structure is never broken", () => {
    const html = markdownToHtml("## Energy $$E = mc^2$$");
    expect(html).toContain("<h2>");
    expect(html).toContain('<span data-math-inline="" data-latex="E = mc^2">');
    expect(html).not.toContain("data-math-block");
  });
});

describe("textToHtml with LaTeX", () => {
  it("detects inline and display math in plain text imports", () => {
    const html = textToHtml("Let $x > 0$.\n\n$$\\int_0^\\infty e^{-x} dx = 1$$\n\nCosts $5 and $10.");
    expect(html).toContain('<span data-math-inline="" data-latex="x &gt; 0">');
    expect(html).toContain('<div data-math-block="" data-latex="\\int_0^\\infty e^{-x} dx = 1" data-numbered="true">');
    expect(html).toContain("<p>Costs $5 and $10.</p>");
  });
});

describe("transformSliceMath (copy-paste into Docs editor)", () => {
  it("converts inline and display math in pasted paragraphs while preserving marks", () => {
    const bold = schema.marks.bold.create();
    const para = schema.nodes.paragraph.create(null, [
      schema.text("The "),
      schema.text("Bloch vector", [bold]),
      schema.text(String.raw` $\vec{r} \in \mathbb{R}^3$: $$|\vec{r}| = 1$$ Done.`),
    ]);
    const slice = new Slice(Fragment.from(para), 1, 1);
    const out = transformSliceMath(slice, schema);

    expect(out.content.childCount).toBe(3);
    expect(out.content.child(0).type.name).toBe("paragraph");
    expect(out.content.child(1).type.name).toBe("mathBlock");
    expect(out.content.child(1).attrs.latex).toBe(String.raw`|\vec{r}| = 1`);
    expect(out.content.child(2).type.name).toBe("paragraph");
    expect(out.content.child(2).textContent).toBe("Done.");

    // Bold mark on "Bloch vector" is preserved.
    const firstPara = out.content.child(0);
    let sawBold = false;
    firstPara.forEach((n) => {
      if (n.isText && n.text === "Bloch vector" && n.marks.some((m) => m.type.name === "bold")) sawBold = true;
    });
    expect(sawBold).toBe(true);
    expect(collectMath(firstPara)).toEqual([{ type: "mathInline", latex: String.raw`\vec{r} \in \mathbb{R}^3` }]);
  });

  it("merges multi-line display equations split across consecutive pasted paragraphs", () => {
    const frag = Fragment.fromArray([
      schema.nodes.paragraph.create(null, schema.text("$$")),
      schema.nodes.paragraph.create(null, schema.text(String.raw`\begin{aligned}`)),
      schema.nodes.paragraph.create(null, schema.text(String.raw`a &= b \\`)),
      schema.nodes.paragraph.create(null, schema.text(String.raw`c &= d`)),
      schema.nodes.paragraph.create(null, schema.text(String.raw`\end{aligned}`)),
      schema.nodes.paragraph.create(null, schema.text("$$")),
    ]);
    const out = transformSliceMath(new Slice(frag, 1, 1), schema);

    expect(out.content.childCount).toBe(1);
    expect(out.content.child(0).type.name).toBe("mathBlock");
    expect(out.openStart).toBe(0);
    expect(out.openEnd).toBe(0);
    expect(out.content.child(0).attrs.latex).toBe(String.raw`\begin{aligned}` + "\n" + String.raw`a &= b \\` + "\n" + String.raw`c &= d` + "\n" + String.raw`\end{aligned}`);
  });

  it("inserts a pasted single display equation into a live EditorState without throwing", () => {
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.paragraph.create(null, schema.text("Before After")),
    ]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 8) });
    const rawSlice = new Slice(
      Fragment.from(schema.nodes.paragraph.create(null, schema.text("$$E = mc^2$$"))),
      1,
      1
    );
    const transformed = transformSliceMath(rawSlice, schema);
    const next = state.apply(state.tr.replaceSelection(transformed));

    expect(collectMath(next.doc)).toEqual([{ type: "mathBlock", latex: "E = mc^2", numbered: true }]);
    expect(next.doc.textContent).toContain("Before");
    expect(next.doc.textContent).toContain("After");
  });

  it("handles equations inside bullet lists and skips code blocks and inline code", () => {
    const codeMark = schema.marks.code.create();
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.bulletList.create(null, [
        schema.nodes.listItem.create(null, [
          schema.nodes.paragraph.create(null, schema.text(String.raw`Measure along $Z$ ($|0\rangle$ vs $|1\rangle$).`)),
        ]),
      ]),
      schema.nodes.codeBlock.create(null, schema.text("const x = `$a + b$`; $$E=mc^2$$")),
      schema.nodes.paragraph.create(null, [
        schema.text("Code: "),
        schema.text("$x^2$", [codeMark]),
        schema.text(" vs math: $x^2$."),
      ]),
    ]);

    const transformed = transformDocMath(doc, schema);
    expect(collectMath(transformed)).toEqual([
      { type: "mathInline", latex: "Z" },
      { type: "mathInline", latex: String.raw`|0\rangle` },
      { type: "mathInline", latex: String.raw`|1\rangle` },
      { type: "mathInline", latex: "x^2" },
    ]);
    // Code block untouched.
    expect(transformed.child(1).textContent).toBe("const x = `$a + b$`; $$E=mc^2$$");
  });

  it("renders every inline and display equation from a full quantum mechanics note cleanly in KaTeX", () => {
    const md = [
      "# 1. Closed-System Qubit Formalism (Slides 3–4)",
      "",
      "**Hilbert Space & Bloch Sphere**",
      "",
      String.raw`A pure single-qubit state is a normalized vector in a 2D complex Hilbert space $\mathcal{H}_2 \cong \mathbb{C}^2$:`,
      String.raw`$$|\psi\rangle = \alpha|0\rangle + \beta|1\rangle, \qquad |\alpha|^2 + |\beta|^2 = 1$$`,
      String.raw`Removing the unobservable global phase lets us parameterize $|\psi\rangle$ by two real angles $(\theta, \varphi)$ with $\theta \in [0,\pi]$, $\varphi \in [0,2\pi)$:`,
      String.raw`$$|\psi\rangle = \cos\!\frac{\theta}{2}|0\rangle + e^{i\varphi}\sin\!\frac{\theta}{2}|1\rangle$$`,
      String.raw`The **Bloch vector** $\vec{r} = (r_x, r_y, r_z) \in \mathbb{R}^3$ connects the abstract state to measurable expectation values of the Pauli operators:`,
      String.raw`$$\vec{r} = (\langle X\rangle, \langle Y\rangle, \langle Z\rangle) = (\sin\theta\cos\varphi,\; \sin\theta\sin\varphi,\; \cos\theta), \qquad |\vec{r}| = 1$$`,
      "",
      "**Pauli Algebra & Unitary Control**",
      "",
      String.raw`The Pauli matrices are uniquely both **Hermitian** ($\sigma_j = \sigma_j^\dagger$, observables with eigenvalues $\pm 1$) and **unitary** ($\sigma_j^\dagger \sigma_j = I$, reversible gates):`,
      String.raw`$$X = \begin{pmatrix}0 & 1\\ 1 & 0\end{pmatrix}, \qquad Y = \begin{pmatrix}0 & -i\\ i & 0\end{pmatrix}, \qquad Z = \begin{pmatrix}1 & 0\\ 0 & -1\end{pmatrix}$$`,
      String.raw`They satisfy the $\mathfrak{su}(2)$ commutation relations $[X,Y] = 2iZ$, $[Y,Z] = 2iX$, $[Z,X] = 2iY$. Because $\{I, X, Y, Z\}$ forms a complete basis for all $2\times 2$ Hermitian matrices, any single-qubit Hamiltonian is: $$H = aI + bX + cY + dZ$$ Under a time-independent control Hamiltonian $H = \frac{\hbar\Omega}{2} X$ (where $\Omega$ is the **Rabi frequency**), Schrödinger evolution produces a continuous Bloch-sphere rotation around the $X$-axis: $$U(t) = e^{-iHt/\hbar} = e^{-i\frac{\Omega t}{2} X} = R_x(\Omega t) = \cos\!\left(\frac{\Omega t}{2}\right) I - i\sin\!\left(\frac{\Omega t}{2}\right) X$$`,
      "",
      "- Most hardware natively measures along $Z$ (distinguishing $|0\rangle$ from $|1\rangle$). To measure in the $X$ basis, apply a Hadamard gate ($H|+\rangle = |0\rangle$, $H|-\rangle = |1\rangle$).",
    ].join("\n");

    const html = markdownToHtml(md);
    // No unrendered `$` delimiters remain anywhere in the output.
    const textWithoutAttrs = html.replace(/data-latex="[^"]*"/g, "");
    expect(textWithoutAttrs).not.toContain("$");

    // Extract every data-latex attribute and verify KaTeX renders all of them with throwOnError: true.
    const matches = Array.from(html.matchAll(/<(span|div) data-math-(inline|block)="" data-latex="([^"]*)"/g));
    expect(matches.length).toBeGreaterThanOrEqual(25);
    for (const m of matches) {
      const displayMode = m[2] === "block";
      const latex = m[3]
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"');
      expect(() => katex.renderToString(latex, { displayMode, throwOnError: true, strict: "ignore" }), latex).not.toThrow();
    }
  });

  it("handles XML/HTML sanity of generated math attributes", () => {
    const html = markdownToHtml(String.raw`Check $a < b \& c > d$ and $x < y < z$ and $$x < y$$.`);
    // Verify well-formed XML fragments when wrapped in a root element.
    const wrapped = `<root>${html}</root>`;
    expect(() => new XmldomParser().parseFromString(wrapped, "text/xml")).not.toThrow();
    expect(html).toContain(String.raw`data-latex="a &lt; b \&amp; c &gt; d"`);
    expect(html).toContain('data-latex="x &lt; y &lt; z"');
  });
});
