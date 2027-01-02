import { z } from "zod";

/**
 * Domain models. Everything a source returns is parsed into these before it
 * crosses out of that source's adapter, so an upstream shape change surfaces as
 * a schema error at the boundary instead of an `undefined` three layers away.
 */

/** YouTube's own identifier. Only the InnerTube adapter should speak this. */
export const VideoId = z.string().min(1).brand<"VideoId">();
export type VideoId = z.infer<typeof VideoId>;

export const PlaylistId = z.string().min(1).brand<"PlaylistId">();
export type PlaylistId = z.infer<typeof PlaylistId>;

export const TrackSource = z.enum(["youtube", "local"]);
export type TrackSource = z.infer<typeof TrackSource>;

/**
 * Identity for anything playable, namespaced by source (`yt:dQw4w9WgXcQ`,
 * `local:<hash>`). The queue, the player and the UI speak only this; keeping
 * the source in the string means a mixed queue cannot collide two sources'
 * identifiers, and a persisted queue stays meaningful across restarts.
 */
export const TrackId = z
  .string()
  .regex(/^(yt|local):.+$/, "must be namespaced as `yt:` or `local:`")
  .brand<"TrackId">();
export type TrackId = z.infer<typeof TrackId>;

export function trackIdForVideo(id: VideoId): TrackId {
  return `yt:${id}` as TrackId;
}

/** Inverse of {@link trackIdForVideo}; null for anything not from YouTube. */
export function videoIdFromTrackId(id: TrackId): VideoId | null {
  return id.startsWith("yt:") ? (id.slice(3) as VideoId) : null;
}

export function sourceOf(id: TrackId): TrackSource {
  return id.startsWith("yt:") ? "youtube" : "local";
}

export const Thumbnail = z.object({
  url: z.url(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type Thumbnail = z.infer<typeof Thumbnail>;

export const Artist = z.object({
  name: z.string(),
  channelId: z.string().nullable(),
});
export type Artist = z.infer<typeof Artist>;

/**
 * `premium`: YouTube plays it only for Premium members. `unavailable`: greyed
 * out for another reason, such as the region.
 */
export const Availability = z.enum(["available", "premium", "unavailable"]);
export type Availability = z.infer<typeof Availability>;

/**
 * Whether something is pinned to Home's "Listen again", and the tokens
 * YouTube takes to pin and unpin it. They belong to the account it was sent to.
 */
export const Pin = z.object({
  pinned: z.boolean(),
  pinToken: z.string().min(1),
  unpinToken: z.string().min(1),
});
export type Pin = z.infer<typeof Pin>;

export const Track = z.object({
  id: TrackId,
  title: z.string(),
  artists: z.array(Artist),
  album: z.string().nullable(),
  /** YouTube Music's browse id for the album page. Null for local files. */
  albumId: z.string().nullable().default(null),
  /** Missing for live content, which we do not queue. */
  durationMs: z.number().int().nonnegative().nullable(),
  thumbnails: z.array(Thumbnail),
  isExplicit: z.boolean().default(false),
  /** The album's release year, when the source says. */
  year: z.number().int().nullable().default(null),
  /** Whether the listener can play it, as YouTube Music says on list rows. */
  availability: Availability.default("available"),
  /**
   * The same song as the other kind, a song's music video or a video's song,
   * when YouTube Music names it. Only up-next rows of a signed-in account do.
   */
  counterpart: TrackId.optional(),
  /** Missing when YouTube does not offer to pin it. */
  pin: Pin.optional(),
});
export type Track = z.infer<typeof Track>;

/** Whether a track can go into the queue: not greyed out on YouTube Music. */
export function isPlayable(track: Pick<Track, "availability">): boolean {
  return track.availability === "available";
}

/** Something a browse page links to, drawn as a card: YouTube Music's two-row item. */
export const BrowseCard = z.object({
  kind: z.enum(["album", "playlist", "artist"]),
  /** The browse id to open it with. */
  id: z.string().min(1),
  title: z.string(),
  /** "Album • 1998", "812K monthly audience": YouTube's own summary line. */
  subtitle: z.string().nullable(),
  thumbnails: z.array(Thumbnail),
  /** Missing when YouTube does not offer to pin it. */
  pin: Pin.optional(),
});
export type BrowseCard = z.infer<typeof BrowseCard>;

/**
 * A row of cards on an album or artist page. `more` is where YouTube's "More"
 * button leads when it goes to the artist's full discography: a browse id
 * (`MPAD…`) and the params that pick albums or singles.
 */
export const CardShelf = z.object({
  title: z.string(),
  cards: z.array(BrowseCard),
  more: z.object({ browseId: z.string(), params: z.string().nullable() }).nullable().default(null),
});
export type CardShelf = z.infer<typeof CardShelf>;

/** One item of a list that mixes both: a song or video to play, or a page to open. */
export const TrackOrCard = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("track"), track: Track }),
  z.object({ kind: z.literal("card"), card: BrowseCard }),
]);
export type TrackOrCard = z.infer<typeof TrackOrCard>;

/** A shelf of YouTube Music's Home: a row of cards, or columns of songs. */
export const HomeShelf = z.object({
  title: z.string(),
  /** The small line over the title ("GET COSY", "SIMILAR TO"). */
  strapline: z.string().nullable(),
  /**
   * A row of cards, songs in columns (Quick picks), or large cards
   * (Your daily discover).
   */
  layout: z.enum(["cards", "songs", "large"]),
  items: z.array(TrackOrCard).min(1),
  /** The page YouTube's "More" button opens, when the app can show it. */
  more: z.object({ browseId: z.string(), params: z.string().nullable() }).nullable(),
  /** YouTube offers "Play all": the shelf's songs in order. */
  playAll: z.boolean(),
});
export type HomeShelf = z.infer<typeof HomeShelf>;

/** A mood or activity Home can be narrowed to. `params` asks YouTube for it. */
export const HomeChip = z.object({ title: z.string().min(1), params: z.string().min(1) });
export type HomeChip = z.infer<typeof HomeChip>;

/** One page of Home: YouTube sends a few shelves at a time. */
export const HomePage = z.object({
  shelves: z.array(HomeShelf),
  /** Sent with the first page only. */
  chips: z.array(HomeChip),
  /** YouTube's continuation token for the next shelves, null at the end. */
  more: z.string().nullable(),
});
export type HomePage = z.infer<typeof HomePage>;

export const AlbumPage = z.object({
  id: z.string().min(1),
  title: z.string(),
  subtitle: z.string().nullable(),
  artists: z.array(Artist),
  thumbnails: z.array(Thumbnail),
  tracks: z.array(Track),
  /**
   * The playlist behind the album (`OLAK5uy_…`). Saving, mixing and adding
   * the album to a playlist all go through it.
   */
  audioPlaylistId: z.string().nullable().default(null),
  /** Whether it is in the library. Null when YouTube does not say (signed out). */
  saved: z.boolean().nullable().default(null),
  /** "Other versions", "Releases for you" and the like, under the tracks. */
  shelves: z.array(CardShelf).default([]),
  pin: Pin.optional(),
});
export type AlbumPage = z.infer<typeof AlbumPage>;

/** Who can see a playlist, in YouTube's own words. */
export const PlaylistPrivacy = z.enum(["PUBLIC", "UNLISTED", "PRIVATE"]);
export type PlaylistPrivacy = z.infer<typeof PlaylistPrivacy>;

export const PlaylistPage = z.object({
  id: z.string().min(1),
  title: z.string(),
  /** YouTube's summary line under the title: "Playlist • 2024". */
  subtitle: z.string().nullable(),
  thumbnails: z.array(Thumbnail),
  tracks: z.array(Track),
  /**
   * Each row's own id within the playlist (YouTube's `setVideoId`), in step
   * with `tracks`. Removing or moving a row names it by this, since the same
   * song can be in a playlist twice. Null where YouTube gave none.
   */
  itemIds: z.array(z.string().nullable()).default([]),
  /**
   * Whether it is in the library. Null for your own playlists, which cannot be
   * saved, and when YouTube does not say (signed out).
   */
  saved: z.boolean().nullable().default(null),
  /** Who made it. `channelId` is null when the name links nowhere. */
  owner: Artist.nullable().default(null),
  description: z.string().nullable().default(null),
  /** Known only for your own playlists: YouTube says it on the edit form alone. */
  privacy: PlaylistPrivacy.nullable().default(null),
  /** How many songs YouTube says it holds, before every row has loaded. */
  trackCount: z.number().int().nonnegative().nullable().default(null),
  /** Its total length as YouTube writes it ("1 hour, 5 minutes"), for the same reason. */
  length: z.string().nullable().default(null),
  /** Yours to rename, reorder and delete. */
  editable: z.boolean().default(false),
  pin: Pin.optional(),
});
export type PlaylistPage = z.infer<typeof PlaylistPage>;

export const ArtistPage = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().nullable(),
  /** The wide banner. */
  thumbnails: z.array(Thumbnail),
  /** A square picture of the artist, for a round avatar. */
  avatar: z.array(Thumbnail),
  topSongs: z.array(Track),
  /** The playlist behind "Top songs", when YouTube offers the full list. */
  topSongsPlaylistId: z.string().nullable(),
  /** What the header's "Mix" button plays: the artist's radio. */
  mix: z
    .object({ playlistId: z.string(), videoId: z.string().nullable() })
    .nullable()
    .default(null),
  /** Null when YouTube does not offer the button. */
  subscribed: z.boolean().nullable().default(null),
  /** Albums, singles, "fans might also like", in YouTube's order. */
  shelves: z.array(CardShelf),
  /**
   * The cards of YouTube's "From your library" shelf, signed in: albums and
   * playlists of the artist's in your library. Shown with the songs under
   * "In your library" rather than as a shelf of their own.
   */
  library: z.array(BrowseCard).default([]),
  pin: Pin.optional(),
});
export type ArtistPage = z.infer<typeof ArtistPage>;

/**
 * What a YouTube Music search can be narrowed to, as its chips do, in the
 * chips' order on YouTube Music. The app shows them in this order too.
 */
export const SearchFilter = z.enum([
  "songs",
  "videos",
  "albums",
  "featured-playlists",
  "community-playlists",
  "artists",
]);
export type SearchFilter = z.infer<typeof SearchFilter>;

/** One kind of result. Songs and videos play, the rest open a page. */
export const SearchShelf = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tracks"),
    filter: z.enum(["songs", "videos"]),
    tracks: z.array(Track),
  }),
  z.object({
    kind: z.literal("cards"),
    filter: z.enum(["albums", "featured-playlists", "community-playlists", "artists"]),
    cards: z.array(BrowseCard),
  }),
]);
export type SearchShelf = z.infer<typeof SearchShelf>;

export const SearchResults = z.object({
  /**
   * YouTube Music's top result card: an artist, album, playlist, song or
   * video, with the songs the card lists under it. Only an unfiltered search
   * has one.
   */
  top: z
    .object({
      item: TrackOrCard,
      tracks: z.array(Track),
    })
    .nullable(),
  /** In the order YouTube ranked their best result. */
  shelves: z.array(SearchShelf),
  /** The chips YouTube offered for this query. Empty for a filtered search. */
  filters: z.array(SearchFilter),
});
export type SearchResults = z.infer<typeof SearchResults>;

export const AudioCodec = z.enum([
  "opus",
  "aac",
  "mp3",
  "flac",
  "alac",
  "vorbis",
  "pcm",
  "unknown",
]);
export type AudioCodec = z.infer<typeof AudioCodec>;

/**
 * Which of YouTube's audio formats to play. High is the best bitrate there is,
 * low the smallest, and normal the one nearest 128 kbps.
 */
export const AudioQuality = z.enum(["high", "normal", "low"]);
export type AudioQuality = z.infer<typeof AudioQuality>;

/**
 * A resolved, playable stream.
 *
 * Remote leases are time-limited, so `expiresAt` must be checked before handing
 * one to the player. `headers` exists for sources that bind a URL to the
 * request that fetched it; YouTube's measurably does not, so its leases carry
 * none. A local file is the degenerate case of the same shape --
 * a `file://` URL, no headers, and an `expiresAt` of null -- which is why
 * playback never needs to know which source it is playing.
 */
export const StreamLease = z.object({
  trackId: TrackId,
  url: z.url(),
  /** YouTube's format selector. Null for sources that have no such concept. */
  itag: z.number().int().nullable(),
  codec: AudioCodec,
  /** Null when the container does not report one. */
  bitrate: z.number().int().positive().nullable(),
  /** Set when the audio is a Premium format (itag 774 or 141). */
  isPremiumFormat: z.boolean(),
  /**
   * How far the track sits above YouTube's reference level, in dB, or below it
   * when negative. Stable volume moves it to the reference. Null for local
   * files, which carry ReplayGain tags instead.
   */
  loudnessDb: z.number().nullable(),
  headers: z.record(z.string(), z.string()),
  /** Null means the lease never expires, as for a file on disk. */
  expiresAt: z.number().int().positive().nullable(),
  /** The InnerTube client that resolved it, such as `WEB_REMIX`. Null for local files. */
  playerClient: z.string().nullable(),
  /**
   * Why the song plays below the best its account gets at the chosen quality,
   * for the player to show. Null when it does not.
   */
  degraded: z.string().nullable(),
});
export type StreamLease = z.infer<typeof StreamLease>;

/** Re-resolve rather than risk mpv opening a URL that dies mid-track. */
export const STREAM_LEASE_SAFETY_MARGIN_MS = 5 * 60 * 1000;

export function isLeaseUsable(lease: StreamLease, now: number): boolean {
  if (lease.expiresAt === null) return true;
  return lease.expiresAt - STREAM_LEASE_SAFETY_MARGIN_MS > now;
}
