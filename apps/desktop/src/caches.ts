import { useCallback, useSyncExternalStore } from "react";
import { notifyManager, type Query } from "@tanstack/react-query";
import { cacheClear, cacheInfo, type CacheInfo } from "@ymusic/ipc";
import { clearPlayerScriptCache, playerScriptCacheBytes } from "@ymusic/youtube/host";

import { engine } from "./engine.ts";
import { clearStreamLeases } from "./leases.ts";
import { queryClient } from "./query.ts";
import { forgetSaved } from "./useSavedLibrary.ts";

/** What Settings can empty on its own. Covers of local files are rebuilt instead. */
export type Cache = "artwork" | "pages" | "playback";

/** The disk caches, plus the player script kept in local storage. */
export interface DiskUse extends CacheInfo {
  playerScriptBytes: number;
}

export async function diskUse(): Promise<DiskUse> {
  return { ...(await cacheInfo()), playerScriptBytes: playerScriptCacheBytes(localStorage) };
}

export async function clearCache(cache: Cache): Promise<void> {
  switch (cache) {
    case "artwork":
      return cacheClear("artwork");
    case "pages":
      return clearPages();
    case "playback":
      clearStreamLeases();
      clearPlayerScriptCache(localStorage);
      return engine.clearPlaybackCache();
  }
}

/** Empties all three. One that fails does not keep the others from emptying. */
export async function clearEveryCache(): Promise<void> {
  const results = await Promise.allSettled(
    (["artwork", "pages", "playback"] as const).map(clearCache),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

/** Queries that are not pages: `clearPages` leaves them alone. */
const NOT_PAGES: unknown[] = ["stream", "autostart", "disk-use"];

/**
 * Forgets everything fetched from YouTube that nothing shows or follows, so
 * the next visit fetches it again. The library lists on screen are fetched
 * again now, and stay up until the new ones are in.
 */
function clearPages(): void {
  // Also stops a list of songs still paging, which would store itself again.
  forgetSaved();
  void queryClient.invalidateQueries({ queryKey: ["library-playlists"] });
  queryClient.removeQueries({
    predicate: (query) => query.getObserversCount() === 0 && !NOT_PAGES.includes(query.queryKey[0]),
  });
}

/** How many queries whose key starts with one of `names` hold something. */
export function heldCount(names: readonly string[]): number {
  const held = (query: Query) =>
    query.state.data !== undefined && names.includes(String(query.queryKey[0]));
  return queryClient.getQueryCache().findAll({ predicate: held }).length;
}

/** `heldCount`, kept current. `names` must be a constant. */
export function useHeldCount(names: readonly string[]): number {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => heldCount(names), [names]),
  );
}

// Batched, since the cache can change while a component renders.
const subscribe = (changed: () => void) =>
  queryClient.getQueryCache().subscribe(notifyManager.batchCalls(changed));
