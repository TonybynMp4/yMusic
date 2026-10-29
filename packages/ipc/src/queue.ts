import { type PlayHistory, Thumbnail, Track, TrackId, VideoId } from "@ymusic/core";
import { z } from "zod";

import type { QueuePosition } from "./bindings.ts";
import { call, isTauri } from "./tauri.ts";

export type { QueuePosition } from "./bindings.ts";

export const QueueFrom = z.object({
  title: z.string(),
  device: z.string().nullable(),
  /** A cover to show with the name. Only a tuned radio has one, drawn by YouTube. */
  thumbnails: z.array(Thumbnail).optional(),
  /** The mix or radio whose tuning chips show above the queue. */
  radio: z.string().optional(),
  /** The chip playing, when one other than the mix itself was picked. */
  tuned: z.string().optional(),
});
export type QueueFrom = z.infer<typeof QueueFrom>;

/**
 * The queue as saved in `queue.json`. Rust stores it as it comes, so this
 * schema is its only check: a file that fails it, written by an older build
 * or by hand, reads as nothing saved.
 */
export const SavedQueue = z.object({
  items: z.array(Track).readonly(),
  order: z.array(z.number().int().nonnegative()).readonly(),
  cursor: z.number().int().nonnegative(),
  repeat: z.enum(["off", "all", "one"]),
  shuffle: z.boolean(),
  /**
   * The YouTube playlist the queue was started from, which sharing names,
   * and the songs that came from it: one added to the queue since is shared
   * on its own, not as part of the playlist.
   */
  source: z.object({ playlistId: z.string(), ids: z.array(TrackId).readonly() }).nullable(),
  /**
   * What the queue plays from, shown under "Playing from", and the device it
   * was left on when it came from another one, in the account's words.
   */
  from: QueueFrom.nullable().default(null),
  /**
   * What this device last wrote to the account's server queue, and which
   * account it was. Kept when the queue changes without playing anything.
   */
  shared: z
    .object({ account: z.string(), videoId: VideoId, playlistId: z.string().nullable() })
    .nullable(),
});
export type SavedQueue = z.infer<typeof SavedQueue>;

/** What the last run saved. Nothing outside Tauri, or when the file does not parse. */
export async function queueLoad(): Promise<{
  queue: SavedQueue | null;
  position: QueuePosition | null;
}> {
  if (!isTauri) return { queue: null, position: null };
  const saved = await call("queueLoad");
  const queue = SavedQueue.safeParse(saved.queue);
  if (saved.queue !== null && !queue.success) {
    console.error("ignoring the saved queue", queue.error);
  }
  return { queue: queue.success ? queue.data : null, position: saved.position };
}

/** Replaces the saved queue. Null clears it. */
export async function queueSave(queue: SavedQueue | null): Promise<void> {
  if (!isTauri) return;
  await call("queueSave", queue);
}

export async function queueSavePosition(position: QueuePosition): Promise<void> {
  if (!isTauri) return;
  await call("queueSavePosition", position);
}

/** `play-history.json`: when each track last played, keyed by track id. */
const SavedPlayHistory = z.record(z.string(), z.number()).nullable();

/** The saved play history. Empty outside Tauri, or when the file does not parse. */
export async function playHistoryLoad(): Promise<PlayHistory> {
  if (!isTauri) return {};
  const saved = await call("playHistoryLoad");
  const history = SavedPlayHistory.safeParse(saved);
  if (!history.success) console.error("ignoring the saved play history", history.error);
  return (history.success ? history.data : null) ?? {};
}

export async function playHistorySave(history: PlayHistory): Promise<void> {
  if (!isTauri) return;
  await call("playHistorySave", history);
}
