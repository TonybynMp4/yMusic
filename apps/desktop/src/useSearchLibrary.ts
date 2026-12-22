import { useLayoutEffect, useMemo } from "react";
import { videoIdFromTrackId, type Track, type VideoId } from "@ymusic/core";

import { useRatingOf } from "./Interactions.tsx";
import { LIKED_MUSIC } from "./libraryPlaylists.ts";
import { songLibraryStatus, type SongLibraryStatus } from "./searchLibrary.ts";
import { usePlaylistTracks } from "./useBrowse.ts";
import { useSaved } from "./useSavedLibrary.ts";

const EMPTY_VIDEO_IDS: ReadonlySet<VideoId> = new Set();
const EMPTY_ALBUM_IDS: ReadonlySet<string> = new Set();

/**
 * Loads the signed-in account's library songs, saved albums and Liked Music
 * (`LM`) in the background through the shared Query client caches, streaming
 * updates as pages arrive so search never blocks on a large library.
 *
 * Returns a classifier for song rows, or null while signed out.
 */
export function useSearchLibrary(
  account: string | null,
  syncLiked: (videoIds: Iterable<VideoId>) => void,
): ((track: Track) => SongLibraryStatus) | null {
  const savedSongs = useSaved(account, "songs", "");
  const savedAlbums = useSaved(account, "albums", "");
  const likedTracks = usePlaylistTracks(account === null ? null : LIKED_MUSIC);
  const ratingOf = useRatingOf();

  const likedVideoIds = useMemo(() => {
    if (account === null || likedTracks.length === 0) return EMPTY_VIDEO_IDS;
    const ids = new Set<VideoId>();
    for (const track of likedTracks) {
      const id = videoIdFromTrackId(track.id);
      if (id !== null) ids.add(id);
    }
    return ids;
  }, [account, likedTracks]);

  // Keep RatingStore in sync with loaded Liked Music tracks before paint so
  // badges and row menus agree immediately when LM is already cached or streams in.
  useLayoutEffect(() => {
    if (account !== null) syncLiked(likedVideoIds);
  }, [account, likedVideoIds, syncLiked]);

  const savedSongItems = savedSongs.status === "ready" ? savedSongs.items : null;
  const libraryVideoIds = useMemo(() => {
    if (account === null || savedSongItems === null || savedSongItems.length === 0) {
      return EMPTY_VIDEO_IDS;
    }
    const ids = new Set<VideoId>();
    for (const track of savedSongItems) {
      const id = videoIdFromTrackId(track.id);
      if (id !== null) ids.add(id);
    }
    return ids;
  }, [account, savedSongItems]);

  const savedAlbumItems = savedAlbums.status === "ready" ? savedAlbums.items : null;
  const savedAlbumIds = useMemo(() => {
    if (account === null || savedAlbumItems === null || savedAlbumItems.length === 0) {
      return EMPTY_ALBUM_IDS;
    }
    return new Set(savedAlbumItems.map((album) => album.id));
  }, [account, savedAlbumItems]);

  return useMemo(() => {
    if (account === null) return null;
    const membership = { libraryVideoIds, savedAlbumIds, ratingOf };
    return (track: Track) => songLibraryStatus(track, membership);
  }, [account, libraryVideoIds, savedAlbumIds, ratingOf]);
}
