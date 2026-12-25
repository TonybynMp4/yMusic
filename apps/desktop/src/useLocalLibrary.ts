import { useCallback, useEffect, useState } from "react";
import type { Thumbnail } from "@ymusic/core";
import {
  isTauri,
  libraryAddFolder,
  libraryFolderCover,
  libraryFolders,
  libraryRebuildArt,
  libraryRemoveFolder,
  libraryScan,
  librarySearch,
  type LocalTrack,
  type ScanReport,
} from "@ymusic/ipc";

import { errorMessage } from "./errors.ts";

export interface LocalLibraryState {
  /** Every local track, for the folder pages. */
  all: LocalTrack[];
  /** Local tracks matching the search, empty for a blank one. */
  matches: LocalTrack[];
  folders: string[];
  /**
   * Each folder's own cover image, by path, for its sidebar row and page. A
   * folder without one has no key. Songs never use these.
   */
  covers: Record<string, Thumbnail[]>;
  loading: boolean;
  /** The last scan's result, shown so an unreadable file is not silent. */
  report: ScanReport | null;
  error: string | null;
}

export type LocalLibrary = ReturnType<typeof useLocalLibrary>;

const NOT_DESKTOP = "Local files need the desktop app.";

export function useLocalLibrary(query: string) {
  const [state, setState] = useState<LocalLibraryState>({
    all: [],
    matches: [],
    folders: [],
    covers: {},
    loading: isTauri,
    report: null,
    error: isTauri ? null : NOT_DESKTOP,
  });

  /**
   * Reads the library again. `loading` is already set. `failure` is what went
   * wrong with the change before it, which a good read must not hide.
   */
  const reload = useCallback(async (failure: string | null = null) => {
    if (!isTauri) {
      setState((s) => ({ ...s, loading: false, error: NOT_DESKTOP }));
      return;
    }
    try {
      // A blank search is everything, matching the Rust side.
      const [all, folders] = await Promise.all([librarySearch(""), libraryFolders()]);
      setState((s) => ({ ...s, all, folders, loading: false, error: failure }));
      // Looked up on every reload, which follows each scan, so a cover added,
      // replaced or removed since shows. After the songs, so art never holds
      // them up, and a failed lookup only costs the art.
      const found = await Promise.all(
        folders.map(async (folder) => {
          const thumbnails = await libraryFolderCover(folder).catch((): Thumbnail[] => []);
          return [folder, thumbnails] as const;
        }),
      );
      const covers = Object.fromEntries(found.filter(([, thumbnails]) => thumbnails.length > 0));
      setState((s) => ({ ...s, covers }));
    } catch (error) {
      const message = String(error);
      setState((s) => ({ ...s, loading: false, error: message }));
    }
  }, []);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- reload sets state only after it awaits
    if (isTauri) void reload();
  }, [reload]);

  // Debounced so typing does not fire a query per keystroke; the Rust side is
  // fast enough that 150ms is imperceptible but collapses a burst into one.
  const [version, setVersion] = useState(0);
  const searching = isTauri && query.trim().length > 0;
  if (!searching && state.matches.length > 0) setState((s) => ({ ...s, matches: [] }));
  useEffect(() => {
    const trimmed = query.trim();
    if (!isTauri || trimmed.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      librarySearch(trimmed).then(
        (matches) => !cancelled && setState((s) => ({ ...s, matches })),
        () => !cancelled && setState((s) => ({ ...s, matches: [] })),
      );
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- version reruns the search after a change
  }, [query, version]);

  /**
   * Runs a change to the library, then reloads it and any search showing.
   * Resolves to why the change failed, or null.
   */
  const change = useCallback(
    async (run: () => Promise<ScanReport | null | void>): Promise<string | null> => {
      let failure: string | null = null;
      setState((s) => ({ ...s, loading: true }));
      try {
        const report = await run();
        if (report) setState((s) => ({ ...s, report }));
      } catch (error) {
        failure = errorMessage(error);
      }
      await reload(failure);
      setVersion((v) => v + 1);
      return failure;
    },
    [reload],
  );

  const addFolder = useCallback(() => change(() => libraryAddFolder()), [change]);

  const removeFolder = useCallback(
    (path: string) => change(() => libraryRemoveFolder(path)),
    [change],
  );

  const rescan = useCallback(() => change(libraryScan), [change]);

  /** Reads every song's cover again. */
  const rebuildArt = useCallback(() => change(libraryRebuildArt), [change]);

  return { ...state, addFolder, removeFolder, rescan, rebuildArt };
}

/** The tracks under `folder`, by path prefix. Either separator, for Windows. */
export function tracksIn(all: readonly LocalTrack[], folder: string): LocalTrack[] {
  const normal = (path: string) => path.replaceAll("\\", "/");
  const base = normal(folder);
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return all.filter((track) => normal(track.path).startsWith(prefix));
}

/** The last path segment, for a folder's display name. */
export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
