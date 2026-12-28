import { useEffect, useEffectEvent, useRef, useState } from "react";
import { isPlayable, type Track, type TrackId } from "@ymusic/core";

import { engine } from "./engine.ts";

/** The queue is topped up while fewer songs than this are left to come. */
const ENOUGH = 100;

/** Batches asked for in a row when each holds only songs the queue has. */
const MAX_REPEATS = 8;

interface Feed {
  /** The mix still has songs to give, so autoplay is not needed. */
  feeding: boolean;
  loading: boolean;
}

/**
 * Keeps a queue playing a mix or radio stocked with that mix's next songs.
 * YouTube hands them out some 25 at a time for as long as it is asked, each
 * batch naming the next. See `docs/radio.md`.
 *
 * A batch that fails, or a mix with nothing new, stops the feed until the next
 * song plays, which leaves the queue to autoplay meanwhile. It then carries on
 * from where it stopped: a mix started over repeats its first batches, so a
 * long queue would never get past the songs it has.
 */
export function useMixFeed(props: {
  /** The mix the queue plays, or null when it plays none or should not grow. */
  mix: string | null;
  /** How many songs come after the current one. */
  left: number;
  trackId: TrackId | null;
  queued: readonly Track[];
  onSongs: (tracks: Track[]) => void;
}): Feed {
  const { mix, left, trackId } = props;
  const [stopped, setStopped] = useState<{ mix: string; at: TrackId | null } | null>(null);
  /** Bumped by each batch, so a queue still short asks for another. */
  const [batch, setBatch] = useState(0);
  /** Where the mix was left: the engine's handle for its next batch. */
  const place = useRef<{ mix: string; more: string | null } | null>(null);

  const feeding =
    mix !== null && trackId !== null && !(stopped?.mix === mix && stopped.at === trackId);
  const wanted = feeding && left < ENOUGH ? mix : null;

  const take = useEffectEvent((tracks: readonly Track[]): boolean => {
    const known = new Set(props.queued.map((t) => t.id));
    const fresh = tracks.filter((t) => !known.has(t.id) && isPlayable(t));
    if (fresh.length === 0) return false;
    props.onSongs(fresh);
    return true;
  });
  const stop = useEffectEvent((of: string) => setStopped({ mix: of, at: trackId }));

  useEffect(() => {
    if (wanted === null) return;
    let cancelled = false;
    void (async () => {
      for (let i = 0; i < MAX_REPEATS; i++) {
        const next = await nextBatch(wanted, place.current);
        if (cancelled) return;
        place.current = { mix: wanted, more: next.more };
        if (take(next.tracks)) {
          setBatch((n) => n + 1);
          return;
        }
        if (next.more === null) break;
      }
      stop(wanted);
    })().catch((error: unknown) => {
      console.error("could not load more of the mix", error);
      if (cancelled) return;
      stop(wanted);
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- batch asks again while the queue is short
  }, [wanted, batch]);

  return { feeding, loading: wanted !== null };
}

/**
 * The batch after `place`, or the mix's first. The engine keeps only its
 * newest handles, so one that no longer works starts the mix over, and the
 * songs already queued are passed over.
 */
async function nextBatch(
  mix: string,
  place: { mix: string; more: string | null } | null,
): Promise<{ tracks: Track[]; more: string | null }> {
  if (place?.mix === mix && place.more !== null) {
    try {
      return await engine.mixMore(place.more);
    } catch (error) {
      console.warn("could not continue the mix, starting it over", error);
    }
  }
  return engine.openMix(mix);
}
