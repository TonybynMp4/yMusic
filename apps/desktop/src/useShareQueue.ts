import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type TrackId, videoIdFromTrackId } from "@ymusic/core";
import type { SavedQueue } from "@ymusic/ipc";

import { engine as youtube } from "./engine.ts";
import type { useRatings } from "./useRatings.ts";

/**
 * Makes the song playing the account's queue on YouTube's servers, and learns
 * its rating from the answer. `onRated` runs when that arrives while the song
 * is still the current one. Returns what was last shared, and a setter for
 * a restored queue.
 */
export function useShareQueue(
  trackId: TrackId | null,
  playing: boolean,
  account: string | null,
  ratings: ReturnType<typeof useRatings>,
  playlistOf: (id: TrackId) => string | null,
  onRated: (id: TrackId) => void,
) {
  /**
   * What this device last made the account's server queue. Saved with the
   * queue, so the next launch can tell whether another device played since.
   */
  const [shared, setShared] = useState<SavedQueue["shared"]>(null);
  /** The current track, for answers that arrive after it may have changed. */
  const currentId = useEffectEvent(() => trackId);
  const answered = useEffectEvent(onRated);

  // Once a YouTube song is playing, make it the account's queue, so YouTube
  // Music on other devices offers to resume it. Only once playing: a queue
  // resumed from elsewhere and still waiting here must not replace itself.
  const sharedId = useRef<TrackId | null>(null);
  const { learn, now } = ratings;
  useEffect(() => {
    if (!playing || trackId === null || sharedId.current === trackId) return;
    const videoId = videoIdFromTrackId(trackId);
    if (videoId === null) return;
    sharedId.current = trackId;
    const playlistId = playlistOf(trackId);
    const asked = now();
    void youtube
      .shareQueue(videoId, playlistId)
      .then((rating) => {
        if (rating === null) return;
        if (account !== null) setShared({ account, videoId, playlistId });
        learn(videoId, rating, asked);
        if (currentId() === trackId) answered(trackId);
      })
      .catch((error: unknown) => console.error("could not share the queue with YouTube", error));
  }, [playing, trackId, learn, now, account, playlistOf]);

  return [shared, setShared] as const;
}
