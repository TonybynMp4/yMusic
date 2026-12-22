import { videoIdFromTrackId, type SearchResults, type Track, type VideoId } from "@ymusic/core";
import type { Rating } from "@ymusic/youtube/host";

/** Whether a YouTube track is liked, saved in the library, or neither. */
export type SongLibraryStatus = "liked" | "library" | "none";

export interface LibraryMembership {
  /** Video ids loaded from Library > Songs (`FEmusic_liked_videos`). */
  libraryVideoIds: ReadonlySet<VideoId>;
  /** Album browse ids (`MPREb_...`) loaded from Library > Albums (`FEmusic_liked_albums`). */
  savedAlbumIds: ReadonlySet<string>;
  /** Rating lookup for the signed-in account, or null return while signed out. */
  ratingOf: (videoId: VideoId) => Rating | null;
}

const RANK: Record<SongLibraryStatus, number> = {
  liked: 0,
  library: 1,
  none: 2,
};

/**
 * Classifies a track against the signed-in account's Liked Music and library.
 * Local files, signed-out lookups and disliked tracks always read as `none`.
 */
export function songLibraryStatus(track: Track, membership: LibraryMembership): SongLibraryStatus {
  const videoId = videoIdFromTrackId(track.id);
  if (videoId === null) return "none";
  const rating = membership.ratingOf(videoId);
  if (rating === null) return "none";
  if (rating === "like") return "liked";
  if (rating === "dislike") return "none";
  if (
    membership.libraryVideoIds.has(videoId) ||
    (track.albumId !== null && membership.savedAlbumIds.has(track.albumId))
  ) {
    return "library";
  }
  return "none";
}

/**
 * Places liked songs first, then songs in the user's library, then the rest,
 * preserving YouTube's order within each group.
 */
export function prioritizeTracks(
  tracks: readonly Track[],
  statusOf: (track: Track) => SongLibraryStatus,
): Track[] {
  if (tracks.length <= 1) return [...tracks];
  return tracks.toSorted((a, b) => RANK[statusOf(a)] - RANK[statusOf(b)]);
}

/**
 * Prioritizes liked and library songs within one search answer.
 *
 * Keeps YouTube Music's top result item first (so an obvious non-library top
 * hit is never hidden) and preserves YouTube's cross-kind shelf order, while
 * prioritizing `top.tracks` and every track shelf (`songs` and `videos`).
 */
export function prioritizeResults(
  results: SearchResults,
  statusOf: (track: Track) => SongLibraryStatus,
): SearchResults {
  return {
    ...results,
    top: results.top
      ? { ...results.top, tracks: prioritizeTracks(results.top.tracks, statusOf) }
      : null,
    shelves: results.shelves.map((shelf) =>
      shelf.kind === "tracks"
        ? { ...shelf, tracks: prioritizeTracks(shelf.tracks, statusOf) }
        : shelf,
    ),
  };
}

/** Appends `next` page's rows after `results`, shelf by shelf. */
function appendSearchResults(results: SearchResults, next: SearchResults): SearchResults {
  const shelves = results.shelves.map((shelf) => {
    const more = next.shelves.find((s) => s.filter === shelf.filter);
    if (shelf.kind === "tracks" && more?.kind === "tracks") {
      return { ...shelf, tracks: [...shelf.tracks, ...more.tracks] };
    }
    if (shelf.kind === "cards" && more?.kind === "cards") {
      return { ...shelf, cards: [...shelf.cards, ...more.cards] };
    }
    return shelf;
  });
  const added = next.shelves.filter((s) => !results.shelves.some((r) => r.filter === s.filter));
  return { ...results, shelves: [...shelves, ...added] };
}

/** Combines one or more search pages into a single `SearchResults`. */
export function combineSearchPages(pages: readonly SearchResults[]): SearchResults | null {
  const [first, ...rest] = pages;
  if (!first) return null;
  return rest.reduce(appendSearchResults, first);
}
