import { Listened, type PlaybackStatus, type Track } from "@ymusic/core";
import { historyRecord } from "@ymusic/ipc";
import { useCallback, useEffect, useRef } from "react";

import { queryClient } from "./query.ts";
import type { PositionStore } from "./usePlayback.ts";

/** One play of one song, from its first moment playing to when it ends. */
interface Play {
  track: Track;
  startedAt: number;
  listened: Listened;
}

function logFailure(error: unknown): void {
  console.error("could not record a listen", error);
}

function heard(play: Play): number {
  return play.listened.take().reduce((sum, [from, to]) => sum + (to - from), 0);
}

/**
 * Keeps every song heard in the listening history on this device, YouTube or
 * local, which is what Recap reads. A play starts at the song's first moment
 * playing and is written when it ends: another song, the end of the queue, or
 * the app closing. Only the time actually heard is sent, and Rust keeps the
 * play when that is enough to count as a listen. While `enabled` is off no new play starts.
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
    const listenedMs = heard(current);
    if (listenedMs <= 0) return;
    void historyRecord(current.track, current.startedAt, listenedMs)
      .then(() => queryClient.invalidateQueries({ queryKey: ["recap"] }))
      .catch(logFailure);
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
      if (status === "paused") play.current.listened.pause();
      return;
    }
    if (status === "playing" && enabled) {
      play.current = { track, startedAt: Date.now(), listened: new Listened() };
    }
  }, [track, trackId, status, enabled, finish]);

  useEffect(
    () =>
      position.subscribe(() => {
        const current = play.current;
        if (current === null || !playing.current) return;
        current.listened.observe(position.get());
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
