import { videoIdFromTrackId, type SearchResults, type Track, type VideoId } from "@ymusic/core";
import type { Rating } from "@ymusic/youtube/host";

/** Whether a YouTube track is liked, saved in the library, or neither. */
export type SongLibraryStatus = "liked" | "library" | "none";

/** Classifies a song row as liked, in the library, or neither. */
export type SongStatusOf = (track: Track) => SongLibraryStatus;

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
 * Words too common to tie a result to a query: "what do you want from me"
 * shares "you" with half of any genre's titles.
 */
const STOPWORDS = new Set([
  "and",
  "are",
  "but",
  "can",
  "did",
  "does",
  "dont",
  "for",
  "from",
  "feat",
  "featuring",
  "had",
  "has",
  "have",
  "her",
  "him",
  "his",
  "how",
  "into",
  "its",
  "just",
  "not",
  "now",
  "off",
  "official",
  "one",
  "our",
  "out",
  "she",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "they",
  "this",
  "too",
  "was",
  "were",
  "what",
  "when",
  "where",
  "who",
  "why",
  "will",
  "with",
  "you",
  "your",
]);

/** Lowercase, accent-free words, split on anything that is not a letter or digit. */
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

/** Scripts written without spaces between words, matched as substrings. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/**
 * Whether a text has anything to do with `query`: it shares a meaningful word
 * (three or more characters, not a stopword) with it. A word may be the start
 * of a longer one, since the query trails what is typed. A query with no
 * meaningful word matches nothing.
 *
 * YouTube Music pads a search page with loosely related filler from the same
 * genre, so a liked song that only shares a genre with the query must keep its
 * place rather than jump above the real matches.
 */
export function searchMatcher(query: string): (text: string) => boolean {
  const tokens = words(query).filter((word) =>
    UNSPACED.test(word) ? word.length >= 2 : word.length >= 3 && !STOPWORDS.has(word),
  );
  if (tokens.length === 0) return () => false;
  return (text) => {
    const haystack = words(text);
    const joined = haystack.join(" ");
    return tokens.some((token) =>
      UNSPACED.test(token)
        ? joined.includes(token)
        : haystack.some((word) => word.startsWith(token)),
    );
  };
}

/** A track's title, album and artists, for `searchMatcher`. */
function trackText(track: Track): string {
  return [track.title, track.album ?? "", ...track.artists.map((a) => a.name)].join(" ");
}

/** Whether a track's title, artists or album match `query`, as `searchMatcher` decides. */
export function searchRelevance(query: string): (track: Track) => boolean {
  const matches = searchMatcher(query);
  return (track) => matches(trackText(track));
}

/**
 * Places liked songs first, then songs in the user's library, then the rest,
 * preserving YouTube's order within each group. Only tracks `isRelevant`
 * accepts move: the rest keep their place among YouTube's results.
 */
export function prioritizeTracks(
  tracks: readonly Track[],
  statusOf: SongStatusOf,
  isRelevant: (track: Track) => boolean,
): Track[] {
  if (tracks.length <= 1) return [...tracks];
  const rank = (track: Track) => (isRelevant(track) ? RANK[statusOf(track)] : RANK.none);
  const ranks = new Map(tracks.map((track) => [track, rank(track)]));
  return tracks.toSorted((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0));
}

/**
 * Prioritizes liked and library songs that match the query within one search
 * answer.
 *
 * Keeps YouTube Music's top result item first (so an obvious non-library top
 * hit is never hidden) and preserves YouTube's cross-kind shelf order, while
 * prioritizing `top.tracks` and every track shelf (`songs` and `videos`).
 *
 * `matches` is the query's `searchMatcher`. The songs listed under the top
 * result come without artists, so when the top result itself matches (an
 * artist card for "boston manor"), every song under it counts as a match.
 */
export function prioritizeResults(
  results: SearchResults,
  statusOf: SongStatusOf,
  matches: (text: string) => boolean,
): SearchResults {
  const isRelevant = (track: Track) => matches(trackText(track));
  const top = results.top;
  const topMatches =
    top !== null &&
    (top.item.kind === "card" ? matches(top.item.card.title) : isRelevant(top.item.track));
  return {
    ...results,
    top: top
      ? {
          ...top,
          tracks: prioritizeTracks(top.tracks, statusOf, topMatches ? () => true : isRelevant),
        }
      : null,
    shelves: results.shelves.map((shelf) =>
      shelf.kind === "tracks"
        ? { ...shelf, tracks: prioritizeTracks(shelf.tracks, statusOf, isRelevant) }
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
