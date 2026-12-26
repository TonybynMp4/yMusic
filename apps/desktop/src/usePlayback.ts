import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { PlaybackStatus, StreamLease } from "@ymusic/core";
import { MpvPlaybackEngine } from "@ymusic/ipc";

export interface PlaybackState {
  status: PlaybackStatus;
  durationMs: number | null;
}

/**
 * The playback position, kept out of React state. mpv reports it several
 * times a second, and as state it re-rendered the whole app on every tick,
 * a two-thousand-row playlist included. Only what shows the position
 * subscribes to it, through `usePosition`.
 */
export interface PositionStore {
  get(): number;
  subscribe(listener: () => void): () => void;
}

export function createPositionStore(): PositionStore & { set(positionMs: number): void } {
  let position = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => position,
    set(next) {
      if (next === position) return;
      position = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export function usePosition(store: PositionStore): number {
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * Subscribes to the Rust player once and exposes its transport. The engine is
 * held behind the `PlaybackEngine` interface so swapping libmpv for a platform
 * player on mobile costs nothing above this hook.
 */
export function usePlayback() {
  const [engine] = useState(() => new MpvPlaybackEngine());
  const [state, setState] = useState<PlaybackState>({
    status: "idle",
    durationMs: null,
  });
  const [position] = useState(createPositionStore);

  useEffect(
    () =>
      engine.subscribe((event) => {
        if (event.type === "position") position.set(event.positionMs);
        if (event.type === "ended" || event.type === "advanced") position.set(0);
        setState((previous) => {
          switch (event.type) {
            case "status":
              return previous.status === event.status
                ? previous
                : { ...previous, status: event.status };
            case "position": {
              // Unchanged state is returned as is, so React skips the render.
              const durationMs = event.durationMs ?? previous.durationMs;
              return durationMs === previous.durationMs ? previous : { ...previous, durationMs };
            }
            case "ended":
              return { ...previous, status: "ended" };
            // Still playing; the new song reports its own duration.
            case "advanced":
              return { ...previous, durationMs: null };
            case "error":
              return { ...previous, status: "idle" };
          }
        });
      }),
    [engine, position],
  );

  const load = useCallback(
    async (lease: StreamLease, paused = false, startMs?: number, attempt?: number) => {
      position.set(startMs ?? 0);
      setState({ status: "loading", durationMs: null });
      // A refused load throws on to the caller, which reports it with the
      // track it was for.
      await engine.load(lease, paused, startMs, attempt);
    },
    [engine, position],
  );

  /**
   * Marks a failure that never reached mpv, such as a lease that could not be
   * resolved, as stopped. Without this the UI would sit in "loading" for a
   * song that is never going to play.
   */
  const markFailed = useCallback(() => {
    setState((previous) => ({ ...previous, status: "idle" }));
  }, []);

  return { state, position, engine, load, markFailed };
}
