import { useEffect, useRef, type Dispatch } from "react";
import {
  type QueueAction,
  type QueueState,
  sourceOf,
  type TrackId,
  videoIdFromTrackId,
} from "@ymusic/core";

import { engine as youtube } from "./engine.ts";

/**
 * The seed for autoplay: the last YouTube track in playing order. Local files
 * have no radio, so a queue of only those gets no suggestions.
 */
function radioSeed(queue: QueueState): TrackId | null {
  for (let i = queue.order.length - 1; i >= 0; i--) {
    const track = queue.items[queue.order[i]!];
    if (track && sourceOf(track.id) === "youtube") return track.id;
  }
  return null;
}

/**
 * Autoplay: once the queue is complete, asks YouTube Music what would follow
 * its last song, and keeps that ready to play when the queue runs out.
 * `filling` is true while the queue's source is still arriving.
 */
export function useAutoplay(
  queue: QueueState,
  filling: boolean,
  enabled: boolean,
  dispatch: Dispatch<QueueAction>,
): void {
  const seed = radioSeed(queue);
  const wantsSuggestions =
    enabled &&
    queue.repeat === "off" &&
    !filling &&
    queue.cursor !== null &&
    queue.suggestions.length === 0;
  /** The seed last asked about, so one empty answer is not asked for again and again. */
  const askedSeed = useRef<TrackId | null>(null);
  useEffect(() => {
    if (!wantsSuggestions || seed === null || askedSeed.current === seed) return;
    const videoId = videoIdFromTrackId(seed);
    if (videoId === null) return;
    askedSeed.current = seed;
    let cancelled = false;
    void youtube
      .radio(videoId)
      .then((radio) => {
        if (!cancelled) dispatch({ type: "setSuggestions", tracks: radio });
      })
      .catch((error: unknown) => {
        console.error("could not load autoplay suggestions", error);
        if (!cancelled) askedSeed.current = null;
      });
    return () => {
      cancelled = true;
      if (askedSeed.current === seed) askedSeed.current = null;
    };
  }, [wantsSuggestions, seed, dispatch]);

  // Turned off from the queue or the settings page alike.
  useEffect(() => {
    if (enabled) return;
    askedSeed.current = null;
    dispatch({ type: "setSuggestions", tracks: [] });
  }, [enabled, dispatch]);
}
