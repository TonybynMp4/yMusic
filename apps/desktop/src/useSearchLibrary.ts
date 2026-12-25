import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { videoIdFromTrackId, type Track, type VideoId } from "@ymusic/core";

import { useRatingOf } from "./Interactions.tsx";
import { LIKED_MUSIC } from "./libraryPlaylists.ts";
import { songLibraryStatus, type SongStatusOf } from "./searchLibrary.ts";
import { usePlaylistTracks } from "./useBrowse.ts";
import { useSaved, type SavedState } from "./useSavedLibrary.ts";

const EMPTY_VIDEO_IDS: ReadonlySet<VideoId> = new Set();
const EMPTY_ALBUM_IDS: ReadonlySet<string> = new Set();

export type SyncLiked = (videoIds: Iterable<VideoId>, complete?: boolean) => void;

export interface SearchLibrary {
  /** Classifies a song row, or null while signed out. */
  statusOf: SongStatusOf | null;
  /** Whether saved songs, saved albums and Liked Music have all finished loading. */
  complete: boolean;
}

function videoIdsOf(tracks: readonly Track[]): ReadonlySet<VideoId> {
  if (tracks.length === 0) return EMPTY_VIDEO_IDS;
  const ids = new Set<VideoId>();
  for (const track of tracks) {
    const id = videoIdFromTrackId(track.id);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/** Whether a saved list has nothing more on its way, loaded or failed. */
function settled(state: SavedState<unknown>): boolean {
  return state.status === "error" || (state.status === "ready" && !state.loadingMore);
}

/**
 * Loads the signed-in account's library songs, saved albums and Liked Music
 * (`LM`) in the background through the shared Query client caches, streaming
 * updates as pages arrive so search never blocks on a large library.
 *
 * A Liked Music load that stopped short is resumed once for each `query`, so
 * searching again picks up where it failed.
 */
export function useSearchLibrary(
  account: string | null,
  syncLiked: SyncLiked,
  query: string,
): SearchLibrary {
  const signedIn = account !== null;
  const savedSongs = useSaved(account, signedIn ? "songs" : null, "", true);
  const savedAlbums = useSaved(account, signedIn ? "albums" : null, "");
  const liked = usePlaylistTracks(signedIn ? LIKED_MUSIC : null);
  const ratingOf = useRatingOf();

  const likedVideoIds = useMemo(() => videoIdsOf(liked.tracks), [liked.tracks]);
  // Before paint, so badges and row menus agree as soon as Liked Music is in.
  // The ratings only see it after this render, so the library counts as
  // loaded only once they have.
  const [synced, setSynced] = useState<ReadonlySet<VideoId> | null>(null);
  useLayoutEffect(() => {
    if (!signedIn) return;
    syncLiked(likedVideoIds, liked.complete);
    // oxlint-disable-next-line react/set-state-in-effect -- records that the ratings store, outside React, has these ids
    setSynced(likedVideoIds);
  }, [signedIn, likedVideoIds, liked.complete, syncLiked]);

  // Not on the search it stopped on: that would retry at once, in a loop.
  const resumedFor = useRef(query);
  const { resume } = liked;
  useEffect(() => {
    if (resume === null || resumedFor.current === query) return;
    resumedFor.current = query;
    resume();
  }, [resume, query]);

  const savedSongItems = savedSongs.status === "ready" ? savedSongs.items : null;
  const libraryVideoIds = useMemo(
    () => (savedSongItems === null ? EMPTY_VIDEO_IDS : videoIdsOf(savedSongItems)),
    [savedSongItems],
  );

  const savedAlbumItems = savedAlbums.status === "ready" ? savedAlbums.items : null;
  const savedAlbumIds = useMemo(
    () =>
      savedAlbumItems === null || savedAlbumItems.length === 0
        ? EMPTY_ALBUM_IDS
        : new Set(savedAlbumItems.map((album) => album.id)),
    [savedAlbumItems],
  );

  const statusOf = useMemo(() => {
    if (!signedIn) return null;
    const membership = { libraryVideoIds, savedAlbumIds, ratingOf };
    return (track: Track) => songLibraryStatus(track, membership);
  }, [signedIn, libraryVideoIds, savedAlbumIds, ratingOf]);
  // A Liked Music load that stopped short counts too: nothing more is coming until it resumes.
  const likedSettled = liked.complete || liked.resume !== null;
  const complete =
    signedIn &&
    settled(savedSongs) &&
    settled(savedAlbums) &&
    likedSettled &&
    synced === likedVideoIds;
  return { statusOf, complete };
}
