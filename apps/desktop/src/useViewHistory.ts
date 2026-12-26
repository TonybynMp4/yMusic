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

/** One visit to a page. Two visits to the same page are two objects. */
interface Visit {
  view: View | null;
}

function isSame(a: View | null, b: View | null): boolean {
  return a === b || (a !== null && b !== null && viewKey(a) === viewKey(b));
}

const START: Visit = { view: null };

/**
 * Where you have been, newest last; `null` is search. Every move pushes,
 * sidebar ones included, so Back always returns to the previous screen, at
 * the scroll offset you left it at.
 */
export function useViewHistory() {
  const [history, setHistory] = useState<Visit[]>([START]);
  const visit = history.at(-1) ?? START;
  const depth = history.length - 1;
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  /** The scroll offset of each visit, so Back lands where you left. */
  const scrolls = useRef(new WeakMap<Visit, number>());

  const go = useCallback((next: View | null) => {
    setHistory((visits) => {
      if (isSame(visits.at(-1)?.view ?? null, next)) return visits;
      return [...visits, { view: next }].slice(-HISTORY_LIMIT);
    });
  }, []);
  const back = useCallback(() => {
    setHistory((visits) => (visits.length > 1 ? visits.slice(0, -1) : visits));
  }, []);

  /**
   * Takes a deleted playlist out of history, so Back never lands on it, and
   * leaves its page if that is where you are.
   */
  const removePlaylist = (id: string) => {
    setHistory((visits) => {
      const kept: Visit[] = [];
      for (const entry of visits) {
        if (entry.view?.kind === "playlist" && entry.view.id === id) continue;
        // Two visits to the same page, once apart, become one. The later one
        // stays, so the page on screen doesn't move.
        if (kept.length > 0 && isSame(kept.at(-1)?.view ?? null, entry.view)) kept.pop();
        kept.push(entry);
      }
      return kept.length > 0 ? kept : [{ view: null }];
    });
  };

  // Restores the offset saved for this visit, or the top for a new one. A
  // page the browse cache dropped arrives again a moment later, too short to
  // scroll that far at first, so the offset is applied again as it grows,
  // until it is reached or the user scrolls.
  useLayoutEffect(() => {
    if (!viewport) return;
    const target = scrolls.current.get(visit) ?? 0;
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
  }, [viewport, visit]);

  /** For the scroll area holding the page, whose `viewportRef` is `setViewport`. */
  const onScroll = (event: ReactUIEvent) => {
    if (viewport && event.target === viewport) scrolls.current.set(visit, viewport.scrollTop);
  };

  return { view: visit.view, depth, go, back, removePlaylist, viewport, setViewport, onScroll };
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
