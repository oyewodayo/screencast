
// handlers/keyboardHandlers.ts

interface KeyboardHandlers {
  togglePauseAndPlay?: () => void;
  toggleFullScreenMode?: () => void;
  toggleTheaterMode?: () => void;
  toggleMiniPlayerMode?: () => void;
  toggleMute?: () => void;
  toggleCaptions?: () => void;
  playbackSpeedIncrease?: () => void;
  playbackSpeedReduce?: () => void;
  // Short, precise position nudges (the arrow-key convention every mainstream player - YouTube,
  // VLC, QuickTime - uses). Deliberately separate from the on-screen skip-forward/back buttons,
  // which jump a coarser, user-configurable amount (default 30s) for a different purpose:
  // arrows are for frame-accurate scrubbing, the buttons are for skipping past whole sections.
  seekBackward?: () => void;
  seekForward?: () => void;
  // Comma/period for single-frame stepping is the convention shared by YouTube, video.js, and
  // most desktop NLEs - always pauses first (see stepFrame's own comment, VideoPlayer.tsx).
  stepFrameBackward?: () => void;
  stepFrameForward?: () => void;
  // "?" for a shortcuts overlay is the same convention YouTube, Gmail, and most keyboard-driven
  // web apps share - shown here in the player rather than only buried in Settings > Help.
  toggleShortcutsOverlay?: () => void;
  // Shift+P / Shift+N - YouTube's previous/next-video shortcut, for the player's own prev/next
  // file buttons.
  playPrevious?: () => void;
  playNext?: () => void;
  // E - into the editing timeline (or out of it), the same as Settings > Edit video. Only offered
  // for a video file.
  toggleEditor?: () => void;
  // Smart Study Player shortcuts:
  // N - open Study Mode and focus the quick-note composer
  // S - instant slide capture into Study Notes
  // B - add a chapter bookmark at the current timestamp
  // [ / ] / \ - set A–B study loop start, end, or clear loop
  // 0–9 - seek to 0%–90% of video duration
  quickStudyNote?: () => void;
  quickSnapSlide?: () => void;
  quickAddChapter?: () => void;
  setLoopA?: () => void;
  setLoopB?: () => void;
  clearLoop?: () => void;
  seekPercent?: (fraction: number) => void;
  onPlaybackRateChange?: (rate: number) => void;
  onVolumeChange?: (volume: number) => void;
}

interface KeyboardHandlerOptions {
  // Off for audio, where Dashboard's own keydown listener owns ArrowLeft/Right/Up/Down to
  // switch tracks instead — "j"/"l" remain available for speed either way.
  enableArrowSeek?: boolean;
  // When the video timeline editor is active, Watch-only single-key shortcuts (S slide snap,
  // T theater, C subtitle track, N study note, I mini-player, [ ] \ study loop, Shift+P/N) are
  // suppressed so they never collide with Editor shortcuts (S split, T text, C captions).
  isEditingVideo?: () => boolean;
}

/**
 * Create keyboard event handler for video player
 * @param handlers - Object containing handler functions
 * @param options - Behavior toggles; see KeyboardHandlerOptions
 * @returns Keyboard event handler function
 */
export const createKeyboardHandler = (
  handlers: KeyboardHandlers,
  options?: KeyboardHandlerOptions
): (e: KeyboardEvent) => void => {
  const enableArrowSeek = options?.enableArrowSeek ?? true;

  return (e: KeyboardEvent) => {
    // Don't trigger if user is typing in an input field, dropdown, or editable surface
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        target.getAttribute('role') === 'textbox' ||
        target.getAttribute('role') === 'combobox')
    ) {
      return;
    }
    // These are all plain keys - Ctrl+C, Ctrl+V and the like belong to copy and paste.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const editing = options?.isEditingVideo?.() ?? false;

    if (e.code === "Space" || e.key === " ") {
      // Space also "clicks" whatever button has focus when it's released - the play button just
      // clicked, a transition tile - which played and then paused again 20ms later (so Space
      // seemed to do nothing). Captured in capture phase so Space always pauses/plays immediately.
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (target && target !== document.body && typeof target.blur === "function") target.blur();
      handlers.togglePauseAndPlay?.();
      return;
    }

    switch (e.key) {
      case "k":
      case "K":
        if (e.repeat) {
          e.preventDefault();
          break;
        }
        e.preventDefault();
        handlers.togglePauseAndPlay?.();
        break;
      case "f":
        e.preventDefault();
        handlers.toggleFullScreenMode?.();
        break;
      case "t":
        if (editing) break;
        e.preventDefault();
        handlers.toggleTheaterMode?.();
        break;
      case "i":
        if (editing) break;
        e.preventDefault();
        handlers.toggleMiniPlayerMode?.();
        break;
      case "m":
        e.preventDefault();
        handlers.toggleMute?.();
        break;
      case "ArrowLeft":
        if (!enableArrowSeek) break;
        e.preventDefault();
        handlers.seekBackward?.();
        break;
      case "j":
        e.preventDefault();
        handlers.playbackSpeedReduce?.();
        break;
      case "ArrowRight":
        if (!enableArrowSeek) break;
        e.preventDefault();
        handlers.seekForward?.();
        break;
      case "l":
        e.preventDefault();
        handlers.playbackSpeedIncrease?.();
        break;
      case "c":
        if (editing) break;
        e.preventDefault();
        handlers.toggleCaptions?.();
        break;
      case ",":
        e.preventDefault();
        handlers.stepFrameBackward?.();
        break;
      case ".":
        e.preventDefault();
        handlers.stepFrameForward?.();
        break;
      case "?":
        e.preventDefault();
        handlers.toggleShortcutsOverlay?.();
        break;
      case "P":
        if (editing || !e.shiftKey || !handlers.playPrevious) break;
        e.preventDefault();
        handlers.playPrevious();
        break;
      case "N":
        if (editing || !e.shiftKey || !handlers.playNext) break;
        e.preventDefault();
        handlers.playNext();
        break;
      case "e":
        if (!handlers.toggleEditor || e.repeat) break;
        e.preventDefault();
        handlers.toggleEditor();
        break;
      case "n":
        if (editing || !handlers.quickStudyNote || e.repeat) break;
        e.preventDefault();
        handlers.quickStudyNote();
        break;
      case "s":
        if (editing || !handlers.quickSnapSlide || e.repeat) break;
        e.preventDefault();
        handlers.quickSnapSlide();
        break;
      case "b":
        if (!handlers.quickAddChapter || e.repeat) break;
        e.preventDefault();
        handlers.quickAddChapter();
        break;
      case "[":
        if (editing || !handlers.setLoopA || e.repeat) break;
        e.preventDefault();
        handlers.setLoopA();
        break;
      case "]":
        if (editing || !handlers.setLoopB || e.repeat) break;
        e.preventDefault();
        handlers.setLoopB();
        break;
      case "\\":
        if (editing || !handlers.clearLoop || e.repeat) break;
        e.preventDefault();
        handlers.clearLoop();
        break;
      case "0":
      case "1":
      case "2":
      case "3":
      case "4":
      case "5":
      case "6":
      case "7":
      case "8":
      case "9":
        if (!enableArrowSeek || !handlers.seekPercent) break;
        e.preventDefault();
        handlers.seekPercent(Number(e.key) / 10);
        break;
      default:
        break;
    }
  };
};

