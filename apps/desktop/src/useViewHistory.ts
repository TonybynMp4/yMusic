import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type UIEvent as ReactUIEvent,
} from "react";

import { viewKey, type View } from "./useBrowse.ts";

/** How far back Back can go. */
const HISTORY_LIMIT = 50;

function isSame(a: View | null, b: View | null): boolean {
  return a === b || (a !== null && b !== null && viewKey(a) === viewKey(b));
}

/**
 * Where you have been, newest last; `null` is search. Every move pushes,
 * sidebar ones included, so Back always returns to the previous screen, at
 * the scroll offset you left it at.
 */
export function useViewHistory() {
  const [history, setHistory] = useState<(View | null)[]>([null]);
  const view = history.at(-1) ?? null;
  const depth = history.length - 1;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  /** Scroll offsets by history depth, so Back lands where you left. */
  const scrolls = useRef<number[]>([]);

  const go = useCallback((next: View | null) => {
    setHistory((entries) => {
      if (isSame(entries.at(-1) ?? null, next)) return entries;
      scrolls.current.length = entries.length;
      return [...entries, next].slice(-HISTORY_LIMIT);
    });
  }, []);
  const back = useCallback(() => {
    setHistory((entries) => (entries.length > 1 ? entries.slice(0, -1) : entries));
  }, []);

  /**
   * Takes a deleted playlist out of history, so Back never lands on it, and
   * leaves its page if that is where you are.
   */
  const removePlaylist = (id: string) => {
    const kept: (View | null)[] = [];
    const offsets: number[] = [];
    history.forEach((entry, i) => {
      if (entry?.kind === "playlist" && entry.id === id) return;
      // Two visits to the same page, once apart, become one.
      if (kept.length > 0 && isSame(kept.at(-1) ?? null, entry)) return;
      kept.push(entry);
      offsets.push(scrolls.current[i] ?? 0);
    });
    scrolls.current = offsets;
    setHistory(kept.length > 0 ? kept : [null]);
  };

  // Restores the offset saved for this depth, or the top for a new page. A
  // page the browse cache dropped arrives again a moment later, too short to
  // scroll that far at first, so the offset is applied again as it grows,
  // until it is reached or the user scrolls.
  useLayoutEffect(() => {
    if (!viewport) return;
    const target = scrolls.current[depth] ?? 0;
    viewport.scrollTo({ top: target });
    const content = viewport.firstElementChild;
    if (viewport.scrollTop >= target || !content) return;
    let applied = viewport.scrollTop;
    const observer = new ResizeObserver(() => {
      if (viewport.scrollTop !== applied) return observer.disconnect();
      viewport.scrollTo({ top: target });
      // oxlint-disable-next-line react/immutability -- a local of the effect, never read in render
      applied = viewport.scrollTop;
      if (applied >= target) observer.disconnect();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [viewport, depth]);

  /** For the scroll area holding the page, whose `viewportRef` is `setViewport`. */
  const onScroll = (event: ReactUIEvent) => {
    if (viewport && event.target === viewport) scrolls.current[depth] = viewport.scrollTop;
  };

  return { view, depth, go, back, removePlaylist, viewport, setViewport, onScroll };
}

/** The mouse's back button and Alt+Left, as in a browser. */
export function useBackShortcuts(back: () => void): void {
  useEffect(() => {
    const onMouse = (event: MouseEvent) => {
      if (event.button === 3) back();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "ArrowLeft") back();
    };
    window.addEventListener("mouseup", onMouse);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mouseup", onMouse);
      window.removeEventListener("keydown", onKey);
    };
  }, [back]);
}
