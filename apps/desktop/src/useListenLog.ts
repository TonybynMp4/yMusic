import { Listened, type PlaybackStatus, type Track, type TrackId } from "@ymusic/core";
import { historyRecord } from "@ymusic/ipc";
import { useCallback, useEffect, useRef } from "react";

import { queryClient } from "./query.ts";
import type { PositionStore } from "./usePlayback.ts";

/** How often a play is saved while it goes on. The most a sudden quit can lose. */
const SAVE_EVERY_MS = 10_000;

/** One play of one song, from its first moment playing to when it ends. */
interface Play {
  track: Track;
  /** The {@link useListenLog} `picks` it started under. */
  picks: number;
  /** From the player, for a song YouTube listed without its length. */
  durationMs: number | null;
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
  const track = { ...play.track, durationMs: play.track.durationMs ?? play.durationMs };
  await historyRecord(track, play.startedAt, play.heardMs).catch(logFailure);
}

/**
 * Keeps every song heard in the listening history on this device, YouTube or
 * local, which is what Recap reads. A play starts at the song's first moment
 * playing and ends with another song, the end of the queue, or the app
 * closing. It is saved as it goes, because a quit from the tray ends the page
 * with no warning. Only the time actually heard is sent, and Rust decides
 * whether that is enough to count as a listen. Search results come without a
 * length, which that depends on, so `durationMs` is the one the player found.
 * While `enabled` is off no new play starts. `picks` goes up whenever a song is
 * picked: picking the one you hear again ends its play and starts another.
 *
 * A play follows `heardId`, the song mpv has, not the queue's `track`. Picking
 * another song moves the queue at once, but mpv plays on, with the old song's
 * status, position and length, until the new one's stream resolves. Until
 * `track` is the song mpv has, it is not what you hear.
 */
export function useListenLog(
  track: Track | null,
  heardId: TrackId | null,
  status: PlaybackStatus,
  durationMs: number | null,
  position: PositionStore,
  enabled: boolean,
  picks = 0,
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

  useEffect(() => {
    if (play.current) {
      // Another song picked does not end the play yet: mpv still plays the old one.
      const pickedAgain = play.current.picks !== picks && track?.id === heardId;
      if (play.current.track.id !== heardId || pickedAgain) finish();
    }
    playing.current = status === "playing";
    if (status === "ended") {
      finish();
      return;
    }
    if (play.current) {
      // The same song, perhaps with fuller details than when it started.
      // The first length is kept: a later one may already be the next song's.
      if (track?.id === heardId) {
        play.current.track = track;
        play.current.durationMs ??= durationMs;
      }
      if (status === "paused") {
        play.current.listened.pause();
        void save(play.current);
      }
      return;
    }
    if (track === null || track.id !== heardId) return;
    if (status === "playing" && enabled) {
      const now = Date.now();
      play.current = {
        track,
        picks,
        durationMs,
        startedAt: now,
        listened: new Listened(),
        heardMs: 0,
        nextSaveAt: now + SAVE_EVERY_MS,
      };
    }
  }, [track, heardId, status, durationMs, enabled, picks, finish]);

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
    window.addEventListener("beforeunload", finish);
    return () => {
      window.removeEventListener("beforeunload", finish);
      finish();
    };
  }, [finish]);
}
