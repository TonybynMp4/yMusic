import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { TrackId } from "@ymusic/core";
import { isTauri } from "@ymusic/ipc";

import { engine } from "../engine.ts";
import { errorMessage } from "../errors.ts";
import { useRatingOf } from "../Interactions.tsx";
import { LIKED_MUSIC } from "../libraryPlaylists.ts";
import type { LibraryLookup } from "../matchReview.ts";
import { queryClient } from "../query.ts";
import { useSaved } from "../useSavedLibrary.ts";

interface LikedResult {
  ids: TrackId[];
  /** False while later pages are still loading. */
  complete: boolean;
  partialError: string | null;
}

/**
 * Every id in Liked Music, a page at a time, shown as they come in. Throws
 * when `signal` aborts or the account changes, so a list cut short is never
 * cached as the whole of it.
 */
export async function loadLikedTrackIds(
  account: string,
  signal: AbortSignal,
  activeAccountRef: RefObject<string | null>,
): Promise<LikedResult> {
  const key = ["match-review-liked", account] as const;
  const checkCurrent = () => {
    if (signal.aborted || activeAccountRef.current !== account) {
      throw new DOMException("Stopped loading Liked Music", "AbortError");
    }
  };
  const showSoFar = (ids: TrackId[]) => {
    // A full list from before is better than the start of a new one.
    if (queryClient.getQueryData<LikedResult>(key)?.complete) return;
    queryClient.setQueryData<LikedResult>(key, {
      ids: [...ids],
      complete: false,
      partialError: null,
    });
  };

  const first = await engine.playlist(LIKED_MUSIC);
  checkCurrent();
  const ids: TrackId[] = first.page.tracks.map((t) => t.id);
  let more = first.more;
  while (more !== null) {
    showSoFar(ids);
    let next;
    try {
      next = await engine.playlistMore(more);
    } catch (err) {
      checkCurrent();
      return {
        ids,
        complete: false,
        partialError: `Loaded ${ids.length} liked songs before an error occurred (${errorMessage(err)}).`,
      };
    }
    checkCurrent();
    for (const track of next.tracks) ids.push(track.id);
    more = next.more;
  }
  return { ids, complete: true, partialError: null };
}

/**
 * Loads the signed-in account's liked songs, library songs, and saved albums
 * so search results can prioritize relevant songs already in the user's library.
 * Stops fetching when the dialog closes or the account switches, and surfaces
 * partial pagination errors instead of caching incomplete lists as healthy.
 */
export function useLibraryLookup(account: string | null, enabled: boolean) {
  const active = enabled ? account : null;
  const activeAccountRef = useRef<string | null>(active);
  useEffect(() => {
    activeAccountRef.current = active;
  }, [active]);

  const savedSongs = useSaved(active, active ? "songs" : null, "");
  const savedAlbums = useSaved(active, active ? "albums" : null, "");
  const ratingOf = useRatingOf();

  const likedQuery = useQuery({
    queryKey: ["match-review-liked", active],
    queryFn: ({ signal }) => loadLikedTrackIds(active!, signal, activeAccountRef),
    enabled: isTauri && active !== null,
    gcTime: 10 * 60 * 1000,
    staleTime: (query) => (query.state.data?.complete ? 5 * 60 * 1000 : 0),
  });

  const libraryIds = useMemo(() => {
    const ids = new Set<string>();
    if (savedSongs.status === "ready") {
      for (const track of savedSongs.items) ids.add(track.id);
    }
    return ids;
  }, [savedSongs]);

  const savedAlbumIds = useMemo(() => {
    const ids = new Set<string>();
    if (savedAlbums.status === "ready") {
      for (const card of savedAlbums.items) ids.add(card.id);
    }
    return ids;
  }, [savedAlbums]);

  const likedIds = useMemo(() => new Set<string>(likedQuery.data?.ids ?? []), [likedQuery.data]);

  const loading =
    active !== null &&
    (savedSongs.status === "loading" ||
      (savedSongs.status === "ready" && savedSongs.loadingMore) ||
      savedAlbums.status === "loading" ||
      likedQuery.isFetching);

  const partialError =
    active === null
      ? null
      : (likedQuery.data?.partialError ??
        (likedQuery.isError
          ? `Could not load Liked Music (${likedQuery.error instanceof Error ? likedQuery.error.message : String(likedQuery.error)}).`
          : null));

  const lookup: LibraryLookup = useMemo(
    () => ({
      signedIn: account !== null,
      likedIds,
      libraryIds,
      savedAlbumIds,
      ratingOf,
    }),
    [account, likedIds, libraryIds, savedAlbumIds, ratingOf],
  );

  return {
    lookup,
    loading,
    partialError,
    retryLiked: () => void likedQuery.refetch(),
  };
}
