import { Listened, type PlaybackStatus, type Track } from "@ymusic/core";
import { historyRecord } from "@ymusic/ipc";
import { useCallback, useEffect, useRef } from "react";

import { queryClient } from "./query.ts";
import type { PositionStore } from "./usePlayback.ts";

/** How often a play is saved while it goes on. The most a sudden quit can lose. */
const SAVE_EVERY_MS = 10_000;

/** One play of one song, from its first moment playing to when it ends. */
interface Play {
  track: Track;
  startedAt: number;
  listened: Listened;
  /** The time heard so far, up to the last save. */
  heardMs: number;
  nextSaveAt: number;
}

function logFailure(error: unknown): void {
  console.error("could not record a listen", error);
}

/** Saves the time heard so far. Rust keeps one row per play and updates it. */
async function save(play: Play): Promise<void> {
  play.nextSaveAt = Date.now() + SAVE_EVERY_MS;
  const more = play.listened.take().reduce((sum, [from, to]) => sum + (to - from), 0);
  if (more <= 0) return;
  play.heardMs += more;
  await historyRecord(play.track, play.startedAt, play.heardMs).catch(logFailure);
}

/**
 * Keeps every song heard in the listening history on this device, YouTube or
 * local, which is what Recap reads. A play starts at the song's first moment
 * playing and ends with another song, the end of the queue, or the app
 * closing. It is saved as it goes, because a quit from the tray ends the page
 * with no warning. Only the time actually heard is sent, and Rust decides
 * whether that is enough to count as a listen. While `enabled` is off no new
 * play starts.
 */
export function useListenLog(
  track: Track | null,
  status: PlaybackStatus,
  position: PositionStore,
  enabled: boolean,
): void {
  const play = useRef<Play | null>(null);
  const playing = useRef(false);

  const finish = useCallback(() => {
    const current = play.current;
    if (current === null) return;
    play.current = null;
    current.listened.pause();
    void save(current).then(() => queryClient.invalidateQueries({ queryKey: ["recap"] }));
  }, []);

  const trackId = track?.id ?? null;
  useEffect(() => {
    if (play.current && play.current.track.id !== trackId) finish();
    playing.current = status === "playing";
    if (status === "ended") {
      finish();
      return;
    }
    if (track === null) return;
    if (play.current) {
      // The same song, perhaps with fuller details than when it started.
      play.current.track = track;
      if (status === "paused") {
        play.current.listened.pause();
        void save(play.current);
      }
      return;
    }
    if (status === "playing" && enabled) {
      const now = Date.now();
      play.current = {
        track,
        startedAt: now,
        listened: new Listened(),
        heardMs: 0,
        nextSaveAt: now + SAVE_EVERY_MS,
      };
    }
  }, [track, trackId, status, enabled, finish]);

  useEffect(
    () =>
      position.subscribe(() => {
        const current = play.current;
        if (current === null || !playing.current) return;
        current.listened.observe(position.get());
        if (Date.now() >= current.nextSaveAt) void save(current);
      }),
    [position],
  );

  useEffect(() => {
    const onUnload = () => finish();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      finish();
    };
  }, [finish]);
}
