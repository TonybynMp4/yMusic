import { YTNodes, type Innertube } from "youtubei.js";
import { trackIdForVideo, type Track, type VideoId } from "@ymusic/core";

import { playlistIdFromBrowseId } from "./browse.ts";
import { callMusicParsed } from "./innertube.ts";
import { isFeatured } from "./search.ts";
import { toTrack, type RawSong } from "./parse.ts";
import type { RawThumbnail } from "./thumbnails.ts";

/** The `/next` params YouTube Music's own "Start radio" buttons send. */
export const START_MIX = "wAEB";

/** A row of YouTube Music's up-next panel, as youtubei.js 18 returns one. */
interface RawPanelVideo {
  type?: unknown;
  video_id?: unknown;
  title?: { toString(): string } | string | null;
  duration?: { seconds?: unknown } | null;
  album?: { id?: unknown; name?: unknown; year?: unknown } | null;
  artists?: readonly { name?: unknown; channel_id?: unknown }[] | null;
  thumbnail?: readonly RawThumbnail[] | null;
  badges?: readonly { icon_type?: unknown }[] | null;
  /** Set on a `PlaylistPanelVideoWrapper`, which holds the row itself. */
  primary?: RawPanelVideo | null;
  /**
   * Also on a wrapper: the row's song or music video, whichever it isn't.
   * YouTube Music sends it only to a signed-in account.
   */
  counterpart?: readonly (RawPanelVideo | null)[] | null;
}

interface UpNextResponse {
  contents?: readonly unknown[] | null;
  /** A token for the next page; youtubei.js leaves it null on the last. */
  continuation?: unknown;
}

/**
 * What YouTube Music would play after `videoId`: the song radio behind its
 * up-next panel and its autoplay. The seed itself leads the panel and is left
 * out.
 */
export async function getRadio(youtube: Innertube, videoId: VideoId): Promise<Track[]> {
  const panel = (await youtube.music.getUpNext(videoId, true)) as unknown as UpNextResponse;
  return radioFrom(panel, videoId);
}

/**
 * A mix of a whole list: "Start radio" on an album, playlist or artist. It is
 * the up-next panel of a radio playlist (`RDAMPL…` for an album or playlist,
 * the artist's own `RDEM…`), and unlike a song radio it keeps its first song.
 */
export async function getMix(
  youtube: Innertube,
  playlistId: string,
  videoId: string | null,
): Promise<Track[]> {
  const response = await callMusicParsed(youtube, "/next", {
    playlistId,
    ...(videoId ? { videoId } : {}),
    params: START_MIX,
  });
  const panel = response.contents_memo?.getType(YTNodes.PlaylistPanel)[0];
  return radioFrom((panel ?? {}) as unknown as UpNextResponse, null);
}

/** What YouTube Music's own Shuffle buttons send with a playlist. */
const SHUFFLE_PARAMS = "wAEB8gECKAE=";
/**
 * What "Shuffle play" sends for one of YouTube Music's editorial playlists
 * (`RDCLAK…`), which come back empty with `SHUFFLE_PARAMS`.
 */
const FEATURED_SHUFFLE_PARAMS = "wAEB8gECGAE=";

/** A page of YouTube Music's shuffle and, when there is one, the token for the next. */
export interface ShufflePage {
  tracks: Track[];
  more: string | null;
}

/**
 * YouTube Music's own shuffle of a playlist or an album's `OLAK5uy…`
 * playlist, with or without the `VL` browse prefix. Null for a mix (`RD…`
 * other than an editorial playlist), which has no fixed list to shuffle.
 *
 * Most playlists come fifty songs a page, as one order of the whole playlist,
 * a song it holds twice included. Editorial playlists come 25 a page, and
 * their later pages can repeat some songs and miss others.
 *
 * The token carries the order's seed, so asking for a page again gives the
 * same songs. It is a plain string, so unlike a youtubei.js continuation it
 * can cross the worker boundary as it is.
 */
export async function getShuffle(
  youtube: Innertube,
  playlistId: string,
): Promise<ShufflePage | null> {
  const id = playlistIdFromBrowseId(playlistId);
  if (id.startsWith("RD") && !isFeatured(id)) return null;
  const response = await callMusicParsed(youtube, "/next", {
    playlistId: id,
    params: isFeatured(id) ? FEATURED_SHUFFLE_PARAMS : SHUFFLE_PARAMS,
    isAudioOnly: true,
  });
  return shufflePageFrom(response.contents_memo?.getType(YTNodes.PlaylistPanel)[0]);
}

export async function getShuffleMore(youtube: Innertube, more: string): Promise<ShufflePage> {
  const response = await callMusicParsed(youtube, "/next", {
    continuation: more,
    isAudioOnly: true,
  });
  return shufflePageFrom(response.continuation_contents);
}

/** Exported for tests. Unlike a radio's, a repeated row stays: the playlist holds it twice. */
export function shufflePageFrom(panel: unknown): ShufflePage {
  const page = (panel ?? {}) as UpNextResponse;
  const tracks: Track[] = [];
  for (const item of page.contents ?? []) {
    const track = trackFromRow(item);
    if (track !== null) tracks.push(track);
  }
  return {
    tracks,
    more: typeof page.continuation === "string" ? page.continuation : null,
  };
}

/**
 * The year `videoId`'s album came out, from the song's own row in its up-next
 * panel: the one place YouTube puts it for a song on its own. Null when the
 * row has no album, as for a music video.
 */
export async function getSongYear(youtube: Innertube, videoId: VideoId): Promise<number | null> {
  const response = await callMusicParsed(youtube, "/next", {
    videoId,
    isAudioOnly: true,
  });
  const panel = response.contents_memo?.getType(YTNodes.PlaylistPanel)[0];
  const tracks = radioFrom((panel ?? {}) as unknown as UpNextResponse, null);
  return tracks.find((track) => track.id === trackIdForVideo(videoId))?.year ?? null;
}

/** Exported for tests, like `songsFrom`. `seed`, the song the radio grew from, is left out. */
export function radioFrom(panel: UpNextResponse, seed: VideoId | null): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>(seed ? [trackIdForVideo(seed)] : []);
  for (const item of panel.contents ?? []) {
    const track = trackFromRow(item);
    if (track === null || seen.has(track.id)) continue;
    seen.add(track.id);
    tracks.push(track);
  }
  return tracks;
}

/** A row of the up-next panel as a track, or null for a row that is not a song. */
function trackFromRow(item: unknown): Track | null {
  const row = item as RawPanelVideo | null;
  const video = row?.primary ?? row;
  if (!video || typeof video.video_id !== "string") return null;
  const track = toTrack({
    id: video.video_id,
    title: video.title?.toString(),
    duration: video.duration ?? null,
    album: video.album ?? null,
    artists: video.artists ?? null,
    thumbnails: video.thumbnail ?? null,
    badges: video.badges ?? null,
    // youtubei.js only reads an album off a byline with an album run, and
    // takes the last run as its year. With no year run that is the album's
    // own name, which an album called "1999" would pass off as a year.
    year: video.album?.year === video.album?.name ? undefined : video.album?.year,
  } satisfies RawSong);
  if (track === null) return null;
  const counterpart = row?.counterpart?.[0]?.video_id;
  if (typeof counterpart === "string" && counterpart !== video.video_id) {
    track.counterpart = trackIdForVideo(counterpart as VideoId);
  }
  return track;
}
