import { useSyncExternalStore } from "react";
import { notifyManager, type Query } from "@tanstack/react-query";
import { cacheClear, cacheInfo, type CacheInfo } from "@ymusic/ipc";
import { clearPlayerScriptCache, playerScriptCacheBytes } from "@ymusic/youtube/host";

import { engine } from "./engine.ts";
import { clearStreamLeases } from "./leases.ts";
import { inUse, queryClient } from "./query.ts";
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
      return cacheClear();
    case "pages":
      return clearPages();
    case "playback": {
      clearPlayerScriptCache(localStorage);
      // Before the leases: a song still resolving asks again as they go.
      const cleared = engine.clearPlaybackCache();
      clearStreamLeases();
      return cleared;
    }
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

/** Something fetched from YouTube that nothing shows, follows or waits for. */
const isIdlePage = (query: Query) => query.meta?.page !== false && !inUse(query);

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
