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
 * How many of `query`'s meaningful words (three or more characters, not a
 * stopword) a text has. A word may be the start of a longer one, since the
 * query trails what is typed. A query with no meaningful word scores 0 for
 * everything.
 *
 * YouTube Music pads a search page with loosely related filler from the same
 * genre, so a liked song that only shares a genre with the query must keep its
 * place rather than jump above the real matches.
 */
export function searchMatcher(query: string): (text: string) => number {
  const tokens = new Set(
    words(query).filter((word) =>
      UNSPACED.test(word) ? word.length >= 2 : word.length >= 3 && !STOPWORDS.has(word),
    ),
  );
  return (text) => {
    const haystack = words(text);
    const joined = haystack.join(" ");
    let score = 0;
    for (const token of tokens) {
      const found = UNSPACED.test(token)
        ? joined.includes(token)
        : haystack.some((word) => word.startsWith(token));
      if (found) score += 1;
    }
    return score;
  };
}

/** A track's title, album and artists, for `searchMatcher`. */
function trackText(track: Track): string {
  return [track.title, track.album ?? "", ...track.artists.map((a) => a.name)].join(" ");
}

/** How many of `query`'s words a track's title, artists or album have, as `searchMatcher` counts. */
export function searchRelevance(query: string): (track: Track) => number {
  const matches = searchMatcher(query);
  return (track) => matches(trackText(track));
}

/**
 * Moves liked songs, then songs in the user's library, up through YouTube's
 * order. Such a song passes those that match fewer of the query's words, and
 * those that match as many but rank lower. So for "muse hush" a liked Muse
 * song stays below "Hush". A song that matches no word (`relevance` 0) keeps
 * its place, and so do songs neither liked nor in the library.
 */
export function prioritizeTracks(
  tracks: readonly Track[],
  statusOf: SongStatusOf,
  relevance: (track: Track) => number,
): Track[] {
  const placed: { track: Track; rank: number; score: number }[] = [];
  for (const track of tracks) {
    const score = relevance(track);
    const rank = score > 0 ? RANK[statusOf(track)] : RANK.none;
    let at = placed.length;
    if (rank < RANK.none) {
      const passes = (other: { rank: number; score: number }) =>
        other.score < score || (other.score === score && other.rank > rank);
      while (at > 0 && passes(placed[at - 1]!)) at -= 1;
    }
    placed.splice(at, 0, { track, rank, score });
  }
  return placed.map(({ track }) => track);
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
 * artist card for "boston manor"), every song under it counts as an equal match.
 */
export function prioritizeResults(
  results: SearchResults,
  statusOf: SongStatusOf,
  matches: (text: string) => number,
): SearchResults {
  const relevance = (track: Track) => matches(trackText(track));
  const top = results.top;
  const topMatches =
    top !== null &&
    (top.item.kind === "card" ? matches(top.item.card.title) : relevance(top.item.track)) > 0;
  return {
    ...results,
    top: top
      ? {
          ...top,
          tracks: prioritizeTracks(top.tracks, statusOf, topMatches ? () => 1 : relevance),
        }
      : null,
    shelves: results.shelves.map((shelf) =>
      shelf.kind === "tracks"
        ? { ...shelf, tracks: prioritizeTracks(shelf.tracks, statusOf, relevance) }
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
