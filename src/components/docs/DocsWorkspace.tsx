// components/docs/DocsWorkspace.tsx
//
// Entry point for the Docs feature, mirroring BoardWorkspace's role for Board: Dashboard.tsx
// renders this one component and hands it a single screen/onScreenChange pair.
import React, { lazy, Suspense, useEffect } from "react";
import DocsHome from "./DocsHome";
import { LibraryFileEntry } from "../../utils/docTypes";

const loadDocsEditor = () => import("./DocsEditor");
const DocsEditor = lazy(loadDocsEditor);

export type DocsScreen = { mode: "home" } | { mode: "editor"; docId: string };

interface DocsWorkspaceProps {
  screen: DocsScreen;
  onScreenChange: (screen: DocsScreen) => void;
  // Passed straight through to DocsEditor's "Link to recording" picker - Dashboard.tsx already
  // owns the flattened file list as its `files` state, so it's threaded down rather than giving
  // Docs its own second file-listing code path.
  libraryFiles: LibraryFileEntry[];
  onOpenLinkedFile?: (path: string, name: string) => void;
}

const DocsWorkspace: React.FC<DocsWorkspaceProps> = ({
  screen,
  onScreenChange,
  libraryFiles,
  onOpenLinkedFile,
}) => {
  useEffect(() => {
    if (screen.mode !== "home") return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => void loadDocsEditor(), { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => void loadDocsEditor(), 600);
    return () => window.clearTimeout(timer);
  }, [screen.mode]);

  return screen.mode === "editor" ? (
    <Suspense
      fallback={
        <div className="w-full h-full flex items-center justify-center bg-gray-50 dark:bg-neutral-950 text-xs text-neutral-500 dark:text-neutral-400">
          Opening document…
        </div>
      }
    >
      <DocsEditor
        docId={screen.docId}
        onBack={() => onScreenChange({ mode: "home" })}
        libraryFiles={libraryFiles}
        onOpenLinkedFile={onOpenLinkedFile}
      />
    </Suspense>
  ) : (
    <DocsHome onOpenDoc={(id) => onScreenChange({ mode: "editor", docId: id })} />
  );
};

export default DocsWorkspace;
