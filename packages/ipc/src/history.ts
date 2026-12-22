import { type Thumbnail, type Track, TrackId } from "@ymusic/core";

import type {
  HeardSong,
  ImportPreview,
  ImportRecord,
  LinkBy,
  MatchReviewList,
  Recap,
  RecapChart,
  RecapChartRange,
  RecapRange,
} from "./bindings.ts";
import { call, isTauri } from "./tauri.ts";

export type {
  HeardArtist,
  HeardSong,
  ImportPreview,
  ImportRecord,
  LinkBy,
  LinkSource,
  LinkedGroup,
  LinkedVersion,
  MatchReviewList,
  Recap,
  RecapAlbum,
  RecapArtist,
  Bucket,
  RecapBucket,
  RecapChart,
  RecapChartRange,
  RecapRange,
  RecapSong,
  ReviewSong,
  SongKind,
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

/** Keeps an artist's picture for Recap, so YouTube is only asked for it once. */
export async function historySetArtistPicture(channelId: string, picture: string): Promise<void> {
  await call("historySetArtistPicture", channelId, picture);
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

/** Forgets every listen on this device. */
export async function historyClear(): Promise<void> {
  await call("historyClear");
}

/** Fast count of unmatched videos and local files for Recap's Match songs button. */
export async function historyUnmatchedCount(): Promise<number> {
  return call("historyUnmatchedCount");
}

/** Songs left unlinked and existing links, for the match review UI. */
export async function historyReviewSongs(): Promise<MatchReviewList> {
  return call("historyReviewSongs");
}

/** Links `sourceTrackId` to `target` (inserting `target` if not yet heard). */
export async function historyLinkSong(
  sourceTrackId: string,
  target: Track,
  by: LinkBy = "user",
): Promise<void> {
  await call("historyLinkSong", sourceTrackId, heardSong(target), by);
}

/** Removes a song's link, or marks an unlinked song as kept separate. */
export async function historyUnlinkSong(trackId: string): Promise<void> {
  await call("historyUnlinkSong", trackId);
}

/** Puts songs previously marked "keep separate" back into the review list. */
export async function historyRestoreDismissed(): Promise<void> {
  await call("historyRestoreDismissed");
}

/** Opens a file picker for a Google Takeout JSON or ZIP and previews what would be imported. */
export async function historyPickTakeout(): Promise<ImportPreview | null> {
  return call("historyPickTakeout");
}

/** Imports YouTube Music plays from a previously previewed Google Takeout token. */
export async function historyImportTakeout(token: string): Promise<ImportRecord> {
  return call("historyImportTakeout", token);
}

/** Forgets a previewed Takeout file that will not be imported. */
export async function historyDiscardTakeoutPreview(token: string): Promise<void> {
  await call("historyDiscardTakeoutPreview", token);
}

/** Lists completed history imports, newest first. */
export async function historyImports(): Promise<ImportRecord[]> {
  return call("historyImports");
}

/** Deletes all plays from one import batch and prunes songs nothing else uses. */
export async function historyUndoImport(importId: number): Promise<number> {
  return call("historyUndoImport", importId);
}
