import { type PlayHistory, type Thumbnail, type Track, TrackId } from "@ymusic/core";

import type { HeardSong, Recap, RecapChart, RecapChartRange, RecapRange } from "./bindings.ts";
import { call, isTauri } from "./tauri.ts";

export type {
  HeardArtist,
  HeardSong,
  Recap,
  RecapAlbum,
  RecapArtist,
  Bucket,
  RecapBucket,
  RecapChart,
  RecapChartRange,
  RecapRange,
  RecapSong,
} from "./bindings.ts";

/** The size covers are asked for at. It only drives layout, so local art may differ. */
const COVER_SIZE = 544;

/** What the listening history keeps of a track. */
function heardSong(track: Track): HeardSong {
  return {
    id: track.id,
    title: track.title,
    artists: track.artists,
    album: track.album,
    albumId: track.albumId,
    durationMs: track.durationMs,
    // Thumbnails come largest first.
    cover: track.thumbnails[0]?.url ?? null,
  };
}

/** A cover kept by the history, as the art components take it. */
export function coverThumbnails(cover: string | null): Thumbnail[] {
  return cover === null ? [] : [{ url: cover, width: COVER_SIZE, height: COVER_SIZE }];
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
    thumbnails: coverThumbnails(song.cover),
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

/**
 * Adds a play to the listening history on this device, or updates the one with
 * the same start. Rust decides whether it counts.
 */
export async function historyRecord(
  track: Track,
  startedAt: number,
  listenedMs: number,
): Promise<void> {
  if (!isTauri) return;
  await call("historyRecord", {
    song: heardSong(track),
    startedAt: Math.round(startedAt),
    utcOffsetMinutes: -new Date(startedAt).getTimezoneOffset(),
    listenedMs: Math.round(listenedMs),
    counterpart: track.counterpart ?? null,
  });
}

export async function historyRecap(range: RecapRange): Promise<Recap> {
  return call("historyRecap", range);
}

/** The listening chart: time heard per day or month, and per hour. */
export async function historyChart(range: RecapChartRange): Promise<RecapChart> {
  return call("historyChart", range);
}

/**
 * Whether the history is kept in its file. False when the file could not be
 * opened: plays are then lost on quit, and the file can't be cleared.
 */
export async function historySaved(): Promise<boolean> {
  return call("historySaved");
}

/**
 * When each song last counted as a listen since `since`, both in ms since the
 * epoch, keyed by track id. Empty outside Tauri.
 */
export async function historyLastPlayed(since: number): Promise<PlayHistory> {
  if (!isTauri) return {};
  return call("historyLastPlayed", Math.round(since));
}

/** Forgets every listen on this device. */
export async function historyClear(): Promise<void> {
  await call("historyClear");
}
