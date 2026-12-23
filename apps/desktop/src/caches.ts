import { useSyncExternalStore } from "react";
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

/** Something fetched from YouTube that nothing shows or follows. */
const isIdlePage = (query: Query) =>
  query.getObserversCount() === 0 && !NOT_PAGES.includes(query.queryKey[0]);

const isStream = (query: Query) => query.queryKey[0] === "stream";

/**
 * Forgets everything fetched from YouTube that nothing shows or follows, so
 * the next visit fetches it again. The library lists on screen are fetched
 * again now, and stay up until the new ones are in.
 */
function clearPages(): void {
  // Also stops a list of songs still paging, which would store itself again.
  forgetSaved();
  void queryClient.invalidateQueries({ queryKey: ["library-playlists"] });
  queryClient.removeQueries({ predicate: isIdlePage });
}

function count(matches: (query: Query) => boolean): number {
  return queryClient
    .getQueryCache()
    .findAll({ predicate: (query) => query.state.data !== undefined && matches(query) }).length;
}

/**
 * How many pages, lists, searches and lookups clearing would drop. Ones on
 * screen are left out, since they stay.
 */
export const idlePageCount = () => count(isIdlePage);

export const streamCount = () => count(isStream);

/** One of the counts above, kept current. */
export function useCacheCount(read: () => number): number {
  return useSyncExternalStore(subscribe, read);
}

// Batched, since the cache can change while a component renders.
const subscribe = (changed: () => void) =>
  queryClient.getQueryCache().subscribe(notifyManager.batchCalls(changed));
