// components/docs/DocCodeBlockView.tsx
//
// Google-Docs-style code block NodeView for Briefcast Docs:
//   - Soft light-grey card (#f1f3f4) by default — never black unless the user toggles dark theme
//   - Language dropdown on the far left backed by CodeBlockLowlight's live token highlighting
//   - Theme toggle (grey / black) + one-click Copy button on the far right
import React, { useState } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { MdCheck, MdContentCopy, MdDarkMode, MdKeyboardArrowDown, MdLightMode } from "react-icons/md";
import "./docCodeHighlight.css";

export const CODE_BLOCK_LANGUAGES: { value: string; label: string }[] = [
  { value: "", label: "Auto" },
  { value: "plaintext", label: "None" },
  { value: "bash", label: "Bash / Shell" },
  { value: "c", label: "C" },
  { value: "cpp", label: "C++" },
  { value: "csharp", label: "C#" },
  { value: "css", label: "CSS" },
  { value: "diff", label: "Diff" },
  { value: "go", label: "Go" },
  { value: "graphql", label: "GraphQL" },
  { value: "xml", label: "HTML / XML" },
  { value: "ini", label: "INI / TOML" },
  { value: "java", label: "Java" },
  { value: "javascript", label: "JavaScript" },
  { value: "json", label: "JSON" },
  { value: "kotlin", label: "Kotlin" },
  { value: "less", label: "Less" },
  { value: "lua", label: "Lua" },
  { value: "makefile", label: "Makefile" },
  { value: "markdown", label: "Markdown" },
  { value: "objectivec", label: "Objective-C" },
  { value: "perl", label: "Perl" },
  { value: "php", label: "PHP" },
  { value: "python", label: "Python" },
  { value: "r", label: "R" },
  { value: "ruby", label: "Ruby" },
  { value: "rust", label: "Rust" },
  { value: "scss", label: "SCSS" },
  { value: "sql", label: "SQL" },
  { value: "swift", label: "Swift" },
  { value: "typescript", label: "TypeScript" },
  { value: "vbnet", label: "VB.NET" },
  { value: "wasm", label: "WebAssembly" },
  { value: "yaml", label: "YAML" },
  { value: "arduino", label: "Arduino" },
];

const LANGUAGE_ALIASES: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  html: "xml",
  svg: "xml",
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  yml: "yaml",
  "c++": "cpp",
  "c#": "csharp",
  cs: "csharp",
  md: "markdown",
  toml: "ini",
  text: "plaintext",
  plain: "plaintext",
  none: "plaintext",
};

const DocCodeBlockView: React.FC<NodeViewProps> = ({ node, updateAttributes, editor }) => {
  const [copied, setCopied] = useState(false);
  const rawLang = ((node.attrs.language as string | null) ?? "").trim().toLowerCase();
  const language = LANGUAGE_ALIASES[rawLang] ?? rawLang;
  const theme: "light" | "dark" = node.attrs.theme === "dark" ? "dark" : "light";
  const isDark = theme === "dark";
  const editable = editor.isEditable;

  const handleCopy = () => {
    const text = node.textContent ?? "";
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <NodeViewWrapper
      className="doc-code-block"
      data-code-theme={theme}
      data-language={language}
    >
      <div contentEditable={false} className="doc-code-bar">
        <div className="doc-code-lang-wrap">
          <select
            aria-label="Code language"
            title="Code language"
            value={CODE_BLOCK_LANGUAGES.some((l) => l.value === language) ? language : ""}
            disabled={!editable}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => updateAttributes({ language: e.target.value || null })}
            className="doc-code-lang-select"
          >
            {CODE_BLOCK_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
          <MdKeyboardArrowDown size={14} className="doc-code-lang-caret" aria-hidden />
        </div>

        <div className="doc-code-actions print:hidden">
          {editable && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => updateAttributes({ theme: isDark ? "light" : "dark" })}
              title={isDark ? "Switch to light grey background" : "Switch to dark background"}
              aria-label={isDark ? "Switch to light grey background" : "Switch to dark background"}
              className="doc-code-action"
            >
              {isDark ? <MdLightMode size={14} /> : <MdDarkMode size={14} />}
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleCopy}
            title={copied ? "Copied!" : "Copy code"}
            aria-label={copied ? "Copied" : "Copy code"}
            className={`doc-code-action ${copied ? "doc-code-action-copied" : ""}`}
          >
            {copied ? <MdCheck size={14} /> : <MdContentCopy size={13.5} />}
          </button>
        </div>
      </div>

      <pre className="doc-code-pre">
        <NodeViewContent as="code" className={language ? `language-${language}` : undefined} />
      </pre>
    </NodeViewWrapper>
  );
};

export default DocCodeBlockView;
