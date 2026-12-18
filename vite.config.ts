import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

// Briefcast runs exclusively in modern desktop WebViews (WebView2, WKWebView, WebKitGTK), all of
// which have supported WOFF2 natively for 10+ years. At bundle time:
//   1. Strip legacy `.woff` / `.ttf` fallback entries from `@font-face` `src` rules that already
//      provide `.woff2`.
//   2. Drop non-Latin `@fontsource/*` script subsets (latin-ext, greek, cyrillic, vietnamese,
//      hebrew) whose `.woff2` files add ~2.1 MB (100+ files) on top of the `latin` subset (which
//      already covers English + Western European accents U+0000-00FF) and KaTeX's own math/Greek
//      fonts. Academic LaTeX `.otf` fonts and KaTeX fonts are kept 100% intact.
const DROPPED_FONTSOURCE_SUBSETS =
  /-(?:latin-ext|cyrillic|cyrillic-ext|greek|greek-ext|vietnamese|hebrew|arabic|devanagari|thai)-\d+-(?:normal|italic)-[A-Za-z0-9_-]+\.woff2\b/i;

function stripLegacyFontsPlugin(): Plugin {
  const dropped = new Set<string>();
  return {
    name: "briefcast-strip-legacy-fonts",
    enforce: "post",
    generateBundle(_options, bundle) {
      dropped.clear();
      for (const item of Object.values(bundle)) {
        if (item.type !== "asset" || !item.fileName.endsWith(".css")) continue;
        const css = typeof item.source === "string" ? item.source : Buffer.from(item.source).toString("utf8");
        const next = css.replace(/@font-face\s*\{[^}]*\}/g, (block) => {
          // Drop non-Latin @fontsource subset @font-face blocks entirely (never touch KaTeX).
          if (!block.includes("KaTeX") && DROPPED_FONTSOURCE_SUBSETS.test(block)) {
            for (const m of block.matchAll(/url\((["']?)([^)"']+)\1\)/gi)) {
              const name = m[2].split("/").pop();
              if (name) dropped.add(name);
            }
            return "";
          }
          if (!block.includes(".woff2")) return block;
          return block.replace(
            /,\s*url\((["']?)([^)"']+\.(?:woff|ttf))\1\)\s*format\((["']?)(?:woff|truetype)\3\)/gi,
            (_match, _q, urlPath: string) => {
              const name = urlPath.split("/").pop();
              if (name) dropped.add(name);
              return "";
            }
          );
        });
        item.source = next;
      }
      if (dropped.size === 0) return;
      for (const [key, item] of Object.entries(bundle)) {
        if (item.type !== "asset") continue;
        const base = item.fileName.split("/").pop() ?? "";
        if (dropped.has(base)) {
          delete bundle[key];
        }
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), stripLegacyFontsPlugin()],

  build: {
    rollupOptions: {
      // The recording-completed popup is a second HTML entry point, not part of the main SPA -
      // it's opened as its own Tauri window (see the create_webview_window call in
      // commands/recording.rs, which points at this exact path).
      //
      // Without listing it here it is simply never built: `vite build` only follows index.html,
      // so dist/ shipped without the page and the popup opened as a blank window in any packaged
      // or `tauri build` binary. It looked fine in `tauri dev` only because the dev server serves
      // arbitrary files straight from the project root, which production has no equivalent of.
      //
      // The HTML lives at the project root, beside index.html, rather than next to its own .tsx
      // under src-tauri/. Vite emits extra HTML inputs at their path relative to the root, and
      // Tauri flatly refuses a frontendDist containing a `src-tauri` folder ("Please isolate your
      // web assets on a separate folder"), so keeping the page there made the build fail outright.
      // The component itself stays in src-tauri/src/views/ - only the entry HTML moved.
      input: {
        main: resolve(__dirname, "index.html"),
        completed_recording: resolve(__dirname, "completed_recording.html"),
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/three/") || id.includes("\\three\\")) return "vendor-three";
          if (id.includes("pdfjs-dist") || id.includes("pdf-lib")) return "vendor-pdf";
          if (id.includes("@tiptap") || id.includes("prosemirror") || id.includes("yjs") || id.includes("y-prosemirror") || id.includes("docx") || id.includes("mammoth") || id.includes("lowlight") || id.includes("highlight.js")) return "vendor-docs";
          if (id.includes("katex")) return "vendor-katex";
          if (id.includes("jszip") || id.includes("@xmldom") || id.includes("xml-js")) return "vendor-office";
          if (id.includes("react-dom") || id.includes("/react/") || id.includes("\\react\\") || id.includes("react-router")) return "vendor-react";
          return undefined;
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // 3. tell vite to ignore watching rust source/build output under src-tauri - but NOT
      // src-tauri/src/views, which holds genuine frontend code (the recording-completed
      // popup's HTML/TSX entry point) that needs to be served and hot-reloaded like any
      // other page in the app. A blanket "**/src-tauri/**" ignore silently stales out edits
      // to that directory until the dev server is restarted.
      ignored: [
        "**/src-tauri/target/**",
        "**/src-tauri/binaries/**",
        "**/src-tauri/icons/**",
        "**/src-tauri/src/commands/**",
        "**/src-tauri/src/services/**",
        "**/src-tauri/src/main.rs",
        "**/src-tauri/Cargo.*",
        "**/src-tauri/tauri.conf.json",
        "**/src-tauri/build.rs",
      ],
    },
  },
}));
