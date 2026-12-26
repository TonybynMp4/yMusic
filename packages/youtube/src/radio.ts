import { YTNodes, type Innertube } from "youtubei.js";
import { trackIdForVideo, type Track, type VideoId } from "@ymusic/core";

import { callMusicParsed } from "./innertube.ts";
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

/**
 * Metadata for `videoId` from its own row in the up-next panel: duration,
 * album, release year, artists, thumbnails, and (when signed in) its song or
 * video counterpart id.
 */
export async function getTrackInfo(youtube: Innertube, videoId: VideoId): Promise<Track | null> {
  const response = await callMusicParsed(youtube, "/next", {
    videoId,
    isAudioOnly: true,
  });
  const panel = response.contents_memo?.getType(YTNodes.PlaylistPanel)[0];
  const tracks = radioFrom((panel ?? {}) as unknown as UpNextResponse, null);
  return tracks.find((track) => track.id === trackIdForVideo(videoId)) ?? null;
}

/**
 * The year `videoId`'s album came out, from the song's own row in its up-next
 * panel: the one place YouTube puts it for a song on its own. Null when the
 * row has no album, as for a music video.
 */
export async function getSongYear(youtube: Innertube, videoId: VideoId): Promise<number | null> {
  return (await getTrackInfo(youtube, videoId))?.year ?? null;
}

/** Exported for tests, like `songsFrom`. `seed`, the song the radio grew from, is left out. */
export function radioFrom(panel: UpNextResponse, seed: VideoId | null): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>(seed ? [seed] : []);
  for (const item of panel.contents ?? []) {
    const row = item as RawPanelVideo | null;
    const video = row?.primary ?? row;
    if (!video || typeof video.video_id !== "string" || seen.has(video.video_id)) continue;
    seen.add(video.video_id);
    const raw: RawSong = {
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
    };
    const track = toTrack(raw);
    if (track === null) continue;
    const counterpart = row?.counterpart?.[0]?.video_id;
    if (typeof counterpart === "string" && counterpart !== video.video_id) {
      track.counterpart = trackIdForVideo(counterpart as VideoId);
    }
    tracks.push(track);
  }
  return tracks;
}
