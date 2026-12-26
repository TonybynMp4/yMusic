import {
  videoIdFromTrackId,
  type SearchResults,
  type Thumbnail,
  type Track,
  type VideoId,
} from "@ymusic/core";
import {
  coverThumbnails,
  type HeardSong,
  type LibraryStatus,
  type LinkBy,
  type LinkedGroup,
  type LinkedVersion,
  type MatcherPick,
  type ReviewSong,
} from "@ymusic/ipc";
import type { Rating } from "@ymusic/youtube/host";

export type { LibraryStatus };

export interface LibraryLookup {
  signedIn: boolean;
  likedIds: ReadonlySet<string>;
  libraryIds: ReadonlySet<string>;
  savedAlbumIds: ReadonlySet<string>;
  ratingOf: (videoId: VideoId) => Rating | null;
}

const STATUS_RANK: Record<LibraryStatus, number> = {
  liked: 0,
  library: 1,
  none: 2,
};

/**
 * Whether a YouTube Music search candidate is liked, saved in the user's
 * library, or neither. Returns null when signed out.
 */
export function libraryStatusOf(track: Track, lookup: LibraryLookup): LibraryStatus | null {
  if (!lookup.signedIn) return null;
  const videoId = videoIdFromTrackId(track.id);
  const rating = videoId ? lookup.ratingOf(videoId) : null;
  if (rating === "like") return "liked";
  if (rating !== "dislike" && lookup.likedIds.has(track.id)) return "liked";
  if (
    lookup.libraryIds.has(track.id) ||
    (track.albumId !== null && lookup.savedAlbumIds.has(track.albumId))
  ) {
    return "library";
  }
  return "none";
}

/**
 * Normalized non-trivial words (length >= 3) for checking whether a search
 * result is actually related to the query before boosting library items.
 */
function queryTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)) {
    if (word.length >= 3) out.add(word);
  }
  return out;
}

function isRelevantToQuery(track: Track, tokens: ReadonlySet<string>): boolean {
  if (tokens.size === 0) return true;
  const hay = [track.title, ...track.artists.map((a) => a.name)].join(" ");
  for (const word of queryTokens(hay)) {
    if (tokens.has(word)) return true;
  }
  return false;
}

/**
 * Stable-sorts search candidates for display:
 * 1. If a match was suggested (`suggestedId`), keep it first.
 * 2. Among candidates relevant to `query`, boost Liked then In-Library above
 *    other relevant results.
 * 3. Unrelated filler tracks from deeper in YouTube Music's results (e.g.
 *    liked songs by a different artist) never jump above relevant results.
 */
export function prioritizeCandidates(
  candidates: readonly Track[],
  lookup: LibraryLookup,
  query = "",
  suggestedId: string | null = null,
): Track[] {
  if (candidates.length <= 1) return [...candidates];
  const tokens = queryTokens(query);
  return candidates
    .map((track, index) => {
      const suggested = suggestedId !== null && track.id === suggestedId ? 0 : 1;
      const relevant = isRelevantToQuery(track, tokens) ? 0 : 1;
      const libRank =
        lookup.signedIn && relevant === 0
          ? STATUS_RANK[libraryStatusOf(track, lookup) ?? "none"]
          : 2;
      return { track, index, suggested, relevant, libRank };
    })
    .sort(
      (a, b) =>
        a.suggested - b.suggested ||
        a.relevant - b.relevant ||
        a.libRank - b.libRank ||
        a.index - b.index,
    )
    .map((entry) => entry.track);
}

/**
 * Extracts deduplicated song or video candidates from a YouTube Music search
 * page, keeping the source track separately as `selfMatch` if YouTube returns
 * the exact same id.
 */
export function songCandidatesFrom(
  results: SearchResults,
  sourceId: string,
  existingIds?: ReadonlySet<string>,
): { candidates: Track[]; selfMatch: Track | null } {
  const seen = new Set<string>(existingIds);
  const out: Track[] = [];
  let selfMatch: Track | null = null;
  const push = (track: Track) => {
    if (track.id === sourceId) {
      selfMatch ??= track;
      return;
    }
    if (seen.has(track.id)) return;
    seen.add(track.id);
    out.push(track);
  };
  if (results.top?.item.kind === "track") push(results.top.item.track);
  for (const shelf of results.shelves) {
    if (shelf.kind === "tracks") {
      for (const track of shelf.tracks) push(track);
    }
  }
  return { candidates: out, selfMatch };
}

/**
 * Strips common upload labels so YouTube Music search focuses on the song.
 * When a video title already includes "Artist - Title" (common on record label
 * and reuploader channels like SUMERIAN or VEVO), avoids prepending the channel
 * name so it does not pollute the query.
 */
export function defaultSearchQuery(song: HeardSong): string {
  const cleaned = song.title
    .replace(
      /\s*[([]\s*(official\s+)?(music\s+)?(video|audio(\s+stream)?|lyric\s+video|mv|m\/v|full\s+album\s+stream|hd|4k)\s*[)\]]/gi,
      "",
    )
    .replace(
      /\s*[-|]\s*(official\s+)?(music\s+)?(video|audio(\s+stream)?|lyric\s+video|mv|m\/v|hd|4k)\s*$/gi,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned || song.title;
  const artist = song.artists[0]?.name ?? "";
  // Tight "ARTIST-title" (like "SAINT SLUMBER-it's okay to be afraid") already
  // carries the artist; only trigger when the left side is ALL CAPS and at
  // least 4 characters (or multi-word) so normal hyphenated words stay intact.
  const tightArtistTitle = /^[A-Z0-9][A-Z0-9\s.&']{3,}-[a-zA-Z0-9]/.test(base);
  if (tightArtistTitle) {
    return base.replace("-", " - ");
  }
  if (!artist) return base;
  if (base.includes(" - ") || base.toLowerCase().includes(artist.toLowerCase())) {
    return base;
  }
  return `${artist} ${base}`;
}

function matchesFilter(text: string, needle: string): boolean {
  return text.toLowerCase().includes(needle);
}

export function reviewMatches(item: ReviewSong, needle: string): boolean {
  if (!needle) return true;
  const artists = item.song.artists.map((a) => a.name).join(" ");
  return (
    matchesFilter(item.song.title, needle) ||
    matchesFilter(artists, needle) ||
    matchesFilter(item.song.id, needle)
  );
}

export function groupMatches(group: LinkedGroup, needle: string): boolean {
  if (!needle) return true;
  const targetArtists = group.target.artists.map((a) => a.name).join(" ");
  if (
    matchesFilter(group.target.title, needle) ||
    matchesFilter(targetArtists, needle) ||
    matchesFilter(group.target.album ?? "", needle) ||
    matchesFilter(group.target.id, needle)
  ) {
    return true;
  }
  return group.versions.some((v) => {
    const va = v.song.artists.map((a) => a.name).join(" ");
    return (
      matchesFilter(v.song.title, needle) ||
      matchesFilter(va, needle) ||
      matchesFilter(v.song.id, needle)
    );
  });
}

/** Starting offset (in seconds) for a quick song preview, skipping long quiet intros. */
export function previewStartSeconds(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 45) return 0;
  return Math.min(30, Math.floor(durationSec * 0.25));
}

/** YouTube Music watch URL for a `yt:` track id, or null for local files. */
export function youtubeWatchUrl(trackId: string): string | null {
  if (!trackId.startsWith("yt:")) return null;
  const videoId = trackId.slice(3);
  return videoId ? `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}` : null;
}

/**
 * Thumbnails for a song from history. Falls back to YouTube's standard
 * `mqdefault.jpg` thumbnail for `yt:` tracks whose cover has not been stored
 * yet (such as Takeout imports); `images.rs` upgrades it to WebP and caches it
 * on disk, and `Art` loads it lazily only for visible rows.
 */
export function songThumbnails(song: HeardSong): Thumbnail[] {
  if (song.cover !== null) return coverThumbnails(song.cover);
  const videoId = song.id.startsWith("yt:") ? song.id.slice(3) : null;
  if (!videoId) return [];
  return [
    {
      url: `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`,
      width: 320,
      height: 180,
    },
  ];
}

/**
 * Plain-language reason a linked version is grouped with its target song,
 * shown on the Linked tab so duplicate-looking YouTube entries make sense at a
 * glance.
 */
export function linkReason(
  group: LinkedGroup,
  ver: LinkedVersion,
): { label: string; detail: string } {
  if (ver.kind === "local") {
    return {
      label: "Local copy",
      detail: "Local audio file counted toward this song.",
    };
  }
  if (ver.kind === "video") {
    return {
      label: "Music video",
      detail: "YouTube video upload counted toward this song.",
    };
  }
  if (group.targetKind === "song" && ver.kind === "song") {
    const albumNote =
      ver.song.album && ver.song.album !== group.target.album ? ` (${ver.song.album})` : "";
    return {
      label: "Another release",
      detail: `Same song under a separate YouTube id${albumNote}. YouTube Music creates a new id for each single, EP, album, or reissue.`,
    };
  }
  return {
    label: "Other version",
    detail: "Another YouTube entry counted toward this song.",
  };
}

/**
 * Compact breakdown of what is linked under a canonical song, e.g.
 * "+4 other releases" or "+1 video, 1 local file".
 */
export function groupBreakdown(group: LinkedGroup): string {
  let releases = 0;
  let videos = 0;
  let locals = 0;
  for (const ver of group.versions) {
    if (ver.kind === "local") locals += 1;
    else if (ver.kind === "video") videos += 1;
    else releases += 1;
  }
  const parts: string[] = [];
  if (releases > 0) {
    const word = group.targetKind === "song" ? "other release" : "song";
    parts.push(`${releases} ${word}${releases === 1 ? "" : "s"}`);
  }
  if (videos > 0) parts.push(`${videos} video${videos === 1 ? "" : "s"}`);
  if (locals > 0) parts.push(`${locals} local file${locals === 1 ? "" : "s"}`);
  return parts.length > 0 ? `+${parts.join(", ")}` : `${group.versions.length} linked`;
}

/**
 * Whether an automatic search should run a fallback Videos query after Songs.
 * Deterministic song matches and high-confidence song model picks stop at once
 * so album songs stay preferred without extra requests.
 */
export function needsVideoFallback(
  songPick: MatcherPick | null,
  songSelfMatch: Track | null,
): boolean {
  if (songSelfMatch !== null) return false;
  if (!songPick || songPick.choiceId === null) return true;
  if (songPick.reason === "youtube" || songPick.reason === "rule") return false;
  return (songPick.confidence ?? 0) < 0.8;
}

/**
 * Decides whether a fallback Videos search beat the initial Songs search.
 * Album songs win ties and close calls. A `videoSelfMatch` alone (which almost
 * any YouTube video triggers when searched in Videos) only switches the view
 * away from Songs when Songs has no plausible candidate (no liked/library song
 * and top model score under 45%).
 */
export function shouldPreferVideos(
  songPick: MatcherPick | null,
  songSelfMatch: Track | null,
  videoPick: MatcherPick | null,
  videoSelfMatch: Track | null,
  songHasPlausibleCandidate = false,
): boolean {
  if (songSelfMatch !== null) return false;
  if (songPick?.reason === "youtube" || songPick?.reason === "rule") return false;

  const videoDeterministic = videoPick?.reason === "youtube" || videoPick?.reason === "rule";
  const videoMatched = videoSelfMatch !== null || videoPick?.choiceId != null;
  if (!videoMatched) return false;

  if (!songPick || songPick.choiceId === null) {
    // Only a self-match on Videos (no other video matched): stay on Songs if
    // Songs already has a plausible candidate (e.g. a liked track or >= 45% score).
    if (videoPick?.choiceId == null && videoSelfMatch !== null && songHasPlausibleCandidate) {
      return false;
    }
    return true;
  }

  const songConf = songPick.confidence ?? 0;
  if (videoDeterministic && songConf < 0.8) return true;
  if (videoPick?.reason === "model" && (videoPick.confidence ?? 0) >= songConf + 0.15) {
    return true;
  }
  return false;
}

/** Who a confirmed link is put down to: the model, if it is the model's own suggestion. */
export function linkByFor(pick: MatcherPick | null, candidateId: string): LinkBy {
  return pick?.choiceId === candidateId && pick.reason === "model" ? "model" : "user";
}

/** Label and tooltip for how a link was created. */
export function linkSourceInfo(by: string): { label: string; detail: string } {
  switch (by) {
    case "user":
      return {
        label: "Manual",
        detail: "Linked by you in Match songs.",
      };
    case "youtube":
      return {
        label: "YouTube",
        detail: "Linked using YouTube Music's own counterpart id.",
      };
    case "model":
      return {
        label: "Model",
        detail: "Linked from an on-device model suggestion.",
      };
    default:
      return {
        label: "Auto rule",
        detail: "Matched automatically by artist and normalized title.",
      };
  }
}

export interface RateLimitInfo {
  isRateLimit: boolean;
  retryAfterMs: number | null;
  message: string;
}

/**
 * Whether an error is YouTube turning requests away (HTTP 429, or the 403 it
 * also answers with when it throttles), so a batch can stop instead of asking
 * for more. youtubei.js reports only the status code, so there is normally no
 * telling when to try again. A `Retry-After` in the message is used if one is
 * ever there.
 */
export function parseRateLimitError(err: unknown): RateLimitInfo {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  const is429 =
    /\b429\b/.test(raw) || lower.includes("too many requests") || lower.includes("rate limit");
  const is403 =
    /\bstatus code 403\b/.test(lower) ||
    (/\b403\b/.test(raw) && (lower.includes("forbidden") || lower.includes("throttle")));
  const isRateLimit = is429 || is403;

  let retryAfterMs: number | null = null;
  const retryMatch = /retry[- ]after[:\s]+(\d+)/i.exec(raw);
  if (retryMatch) {
    const secs = Number(retryMatch[1]);
    if (Number.isFinite(secs) && secs > 0) retryAfterMs = secs * 1000;
  }

  if (!isRateLimit) {
    return { isRateLimit: false, retryAfterMs: null, message: raw };
  }

  if (retryAfterMs !== null) {
    const mins = Math.ceil(retryAfterMs / 60_000);
    const resetAt = new Date(Date.now() + retryAfterMs).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const waitText = mins <= 1 ? "about a minute" : `about ${mins} minutes`;
    return {
      isRateLimit: true,
      retryAfterMs,
      message: `YouTube rate limit reached. Try again later (in ${waitText}, around ${resetAt}).`,
    };
  }

  return {
    isRateLimit: true,
    retryAfterMs: null,
    message: "YouTube rate limit reached. Try again later.",
  };
}
