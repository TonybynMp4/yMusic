import { type Track, TrackId } from "@ymusic/core";

import type { HeardSong, Recap, RecapRange } from "./bindings.ts";
import { call, isTauri } from "./tauri.ts";

export type {
  Artwork,
  HeardArtist,
  HeardSong,
  Recap,
  RecapAlbum,
  RecapArtist,
  RecapDay,
  RecapRange,
  RecapSong,
} from "./bindings.ts";

/** What the listening history keeps of a track. */
export function heardSong(track: Track): HeardSong {
  return {
    id: track.id,
    title: track.title,
    artists: track.artists,
    album: track.album,
    albumId: track.albumId,
    durationMs: track.durationMs,
    thumbnails: track.thumbnails,
  };
}

/** A song from the history as a track the queue can play. */
export function heardTrack(song: HeardSong): Track {
  return {
    id: TrackId.parse(song.id),
    title: song.title,
    artists: song.artists,
    album: song.album,
    albumId: song.albumId,
    durationMs: song.durationMs,
    thumbnails: song.thumbnails,
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

/** Adds a play to the listening history on this device. */
export async function historyRecord(
  track: Track,
  startedAt: number,
  listenedMs: number,
): Promise<void> {
  if (!isTauri) return;
  await call("historyRecord", {
    song: heardSong(track),
    startedAt: Math.round(startedAt),
    listenedMs: Math.round(listenedMs),
  });
}

export async function historyRecap(range: RecapRange): Promise<Recap> {
  return call("historyRecap", range);
}

/** Forgets every listen on this device. */
export async function historyClear(): Promise<void> {
  await call("historyClear");
}
