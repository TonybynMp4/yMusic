import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  type AudioQuality,
  type PlaybackEngine,
  sourceOf,
  type StreamLease,
  type TrackId,
} from "@ymusic/core";

import { leaseKey, leaseOptions } from "./leases.ts";
import { logPlaybackFailure } from "./playbackFailure.ts";
import { queryClient } from "./query.ts";
import { resolveTrack } from "./resolve.ts";
import type { usePlayback } from "./usePlayback.ts";

/** The `attempt` the Rust log gives the reload on another player client. */
const RETRY_ATTEMPT = 2;

/** What the queue wants from mpv, and what it hears back. */
interface LoaderOptions {
  engine: PlaybackEngine;
  load: ReturnType<typeof usePlayback>["load"];
  playing: boolean;
  /** The queue's current track. */
  trackId: TrackId | null;
  /** The track after it, null when there is none or it would be skipped. */
  nextId: TrackId | null;
  audioQuality: AudioQuality;
  /** Asked before a track loads. True when the queue moved past it instead. */
  passOver: (id: TrackId) => boolean;
  /** A track failed for good. */
  onFailed: (id: TrackId, error: unknown) => void;
  /** The current track ended, or mpv went on to the next: the queue has to follow. */
  onAdvance: () => void;
}

/**
 * Keeps mpv on the queue's current track: whenever that changes, resolves it
 * to a lease and hands that to mpv, and the track after it ahead of time.
 *
 * Resolution is deliberately kept asynchronous even though a local file could
 * be turned into a path synchronously, so a slow or failing resolver needs
 * nothing special here.
 */
export function useTrackLoader(options: LoaderOptions) {
  const { engine, load, playing, trackId, nextId, audioQuality } = options;
  const passesOver = useEffectEvent(options.passOver);
  const fail = useEffectEvent(options.onFailed);
  const advance = useEffectEvent(options.onAdvance);
  /** The current track, for events that arrive after it may have changed. */
  const currentId = useEffectEvent(() => trackId);
  /** Bumped to run the load effect again for the same track: by Retry, and when a song is picked, a song ends or mpv goes on. */
  const [attempt, setAttempt] = useState(0);
  /** A track to load without playing it, as a resumed queue waits in the player bar. */
  const cued = useRef<TrackId | null>(null);
  /** Where to start a restored queue's song, until it plays. */
  const resumeAt = useRef<{ trackId: TrackId; ms: number } | null>(null);
  /**
   * Which track we last asked mpv to load. Without it, any re-render that
   * produces the same current track would reload and restart it.
   */
  const loadedId = useRef<TrackId | null>(null);
  /**
   * A load is on its way to replace what mpv plays. Until it lands, mpv ending
   * the old song or going on to its next one must not move the queue.
   */
  const loading = useRef(false);
  /** The track already given its fallback retry, so a second failure sticks. */
  const retried = useRef<TrackId | null>(null);
  /**
   * Whether the user wants the loaded track paused: set when it is cued or
   * paused, cleared on play. Its load and retry read it so neither overrides
   * the user.
   */
  const wantsPaused = useRef(false);
  /**
   * What mpv has appended after the playing track, as `current>next>quality`. Loading
   * a track replaces mpv's playlist, so every load clears it.
   */
  const queued = useRef<string | null>(null);
  /**
   * The track mpv has, set once its load completes or mpv goes on to it.
   * `loadedId` moves as soon as a load starts, before mpv knows about it.
   */
  const inMpv = useRef<TrackId | null>(null);
  /**
   * `inMpv` as state, for what follows the song you hear rather than the queue:
   * the queue moves at once, while mpv plays on until the next lease resolves.
   */
  const [heardId, setHeardId] = useState<TrackId | null>(null);
  /** The only way to move `inMpv`, so the ref and the state never part. */
  const setInMpv = useCallback((id: TrackId | null) => {
    inMpv.current = id;
    setHeardId(id);
  }, []);
  /** The lease mpv is playing, for the degraded badge and stats for nerds. */
  const [streaming, setStreaming] = useState<StreamLease | null>(null);

  /**
   * Read at resolve time, so a change reaches the next song without a reload.
   * The song playing keeps its stream; the ones after it resolve again, since
   * leases are kept per quality (`leases.ts`).
   */
  const quality = useRef(audioQuality);
  useEffect(() => {
    quality.current = audioQuality;
  }, [audioQuality]);

  /** A cached lease while it is still usable, otherwise a fresh one. */
  const leaseFor = useCallback(
    (id: TrackId): Promise<StreamLease> =>
      queryClient.fetchQuery(leaseOptions(quality.current, id)),
    [],
  );

  useEffect(() => {
    if (trackId === null) {
      loading.current = false;
      // Only stop if something was actually playing. Stopping an idle player
      // is both pointless and, outside the Tauri webview, an error.
      if (loadedId.current !== null) {
        loadedId.current = null;
        setInMpv(null);
        setStreaming(null);
        void engine.stop().catch(logPlaybackFailure);
      }
      return;
    }
    // Still loading here means the queue left the song and came back, which
    // cancelled its load.
    if (loadedId.current === trackId && !loading.current) return;
    if (passesOver(trackId)) return;
    loadedId.current = trackId;
    loading.current = true;
    retried.current = null;
    wantsPaused.current = cued.current === trackId;
    cued.current = null;
    if (resumeAt.current?.trackId !== trackId) resumeAt.current = null;

    let cancelled = false;
    void (async () => {
      const lease = await leaseFor(trackId);
      // The user can skip while a lease is in flight; dropping the result is
      // correct, because a newer effect is already resolving the new track.
      if (cancelled) return;
      // Read after the lease, so a play pressed while it resolved holds.
      const paused = wantsPaused.current;
      queued.current = null;
      await load(lease, paused, resumeAt.current?.ms);
      if (!cancelled) loading.current = false;
      setInMpv(trackId);
      setStreaming(lease);
      if (!paused) await engine.play();
    })().catch((error: unknown) => {
      // Resolution happens before mpv is involved, so its failures have no
      // event stream to arrive on. Put them where the player's errors go.
      if (cancelled) return logPlaybackFailure(error);
      loading.current = false;
      fail(trackId, error);
    });

    return () => {
      // oxlint-disable-next-line react/immutability -- a local of the effect, never read in render
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- attempt loads the same track again
  }, [trackId, attempt, engine, load, leaseFor, setInMpv]);

  // Hand mpv the next track while this one plays, so it opens it ahead of
  // time and goes on to it with no gap. Only once playing, so resolving it
  // never competes with the track the user is waiting for. Repeat-one keeps
  // reloading the same track, so it hands over nothing.
  useEffect(() => {
    // Until mpv has the track, Rust would ignore a next meant to follow it.
    if (!playing || trackId === null || inMpv.current !== trackId) return;
    if (nextId === null || nextId === trackId) {
      if (queued.current === null) return;
      queued.current = null;
      void engine.queueNext(trackId, null).catch(logPlaybackFailure);
      return;
    }
    // A change of quality resolves the next track again at the new one.
    const key = `${trackId}>${nextId}>${audioQuality}`;
    if (queued.current === key) return;
    let cancelled = false;
    void leaseFor(nextId)
      .then((lease) => {
        if (cancelled) return;
        queued.current = key;
        return engine.queueNext(trackId, lease);
      })
      .catch((error: unknown) =>
        console.error("could not hand the next track to the player ahead of time", error),
      );
    return () => {
      cancelled = true;
    };
  }, [playing, nextId, trackId, leaseFor, audioQuality, engine]);

  // Once mpv plays it, a reload (a retry, or the song again) starts from the top.
  useEffect(() => {
    if (playing && trackId !== null && inMpv.current === trackId) resumeAt.current = null;
  }, [playing, trackId]);

  // A YouTube stream can resolve fine and still be refused once mpv asks for
  // it, and a 403 surfaces only here. Retry such a track once on the player
  // clients after the one that resolved it before letting the error stand.
  useEffect(
    () =>
      engine.subscribe((event) => {
        if (event.type !== "error") return;
        const failed = event.trackId;
        if (failed === null || failed !== loadedId.current) return;
        if (sourceOf(failed) !== "youtube" || retried.current === failed) {
          fail(failed, event.message);
          return;
        }
        retried.current = failed;
        // The lease mpv refused: `streaming` may not have reached it yet.
        const key = leaseKey(quality.current, failed);
        const refused = queryClient.getQueryData<StreamLease>(key)?.playerClient ?? null;
        queryClient.removeQueries({ queryKey: key, exact: true });
        void (async () => {
          const lease = await resolveTrack(failed, {
            refused,
            quality: quality.current,
          });
          if (loadedId.current !== failed) return;
          queryClient.setQueryData(key, lease);
          // A song paused by the user, or cued by a resumed queue, stays
          // paused; being refused once must not start it playing.
          const paused = wantsPaused.current;
          queued.current = null;
          const startMs = resumeAt.current?.trackId === failed ? resumeAt.current.ms : undefined;
          await load(lease, paused, startMs, RETRY_ATTEMPT);
          setInMpv(failed);
          setStreaming(lease);
          if (!paused) await engine.play();
        })().catch((error: unknown) => {
          if (loadedId.current === failed) fail(failed, error);
          else logPlaybackFailure(error);
        });
      }),
    [engine, load, setInMpv],
  );

  // Auto-advance. `trackEnded` rather than `user` so repeat-one holds here and
  // only here, which is the distinction the reducer encodes.
  useEffect(
    () =>
      engine.subscribe((event) => {
        if (event.type !== "ended" || loading.current) return;
        // The same song can come next: repeat-one, a queue of one on repeat, or
        // a song queued twice in a row. The load effect only runs for a new id
        // or attempt.
        loadedId.current = null;
        setAttempt((n) => n + 1);
        advance();
      }),
    [engine],
  );

  // mpv went on to the appended track by itself. The queue moves to it with
  // nothing to load, and if its next track turns out to be a different one,
  // the load effect loads that over it. That can be the song that just ended,
  // when repeat-one came on too late to take the next one back.
  useEffect(
    () =>
      engine.subscribe((event) => {
        if (event.type !== "advanced") return;
        // The user picked another song while mpv was finishing this one. Its
        // load replaces what mpv started, so the queue stays on it.
        if (loading.current || inMpv.current !== currentId()) return;
        setInMpv(event.trackId);
        loadedId.current = event.trackId;
        setStreaming(
          queryClient.getQueryData<StreamLease>(leaseKey(quality.current, event.trackId)) ?? null,
        );
        retried.current = null;
        queued.current = null;
        setAttempt((n) => n + 1);
        advance();
      }),
    [engine, setInMpv],
  );

  /** Makes `id` load paused, `startMs` in when that is known, once it is the current track. */
  const cue = useCallback((id: TrackId, startMs: number | null) => {
    cued.current = id;
    resumeAt.current = startMs === null ? null : { trackId: id, ms: startMs };
  }, []);

  /** Loads the picked song from the top and plays it, even one that is already current. */
  const startOver = useCallback(() => {
    loadedId.current = null;
    cued.current = null;
    resumeAt.current = null;
    setAttempt((n) => n + 1);
  }, []);

  const play = useCallback(() => {
    wantsPaused.current = false;
    void engine.play().catch(logPlaybackFailure);
  }, [engine]);
  const pause = useCallback(() => {
    wantsPaused.current = true;
    void engine.pause().catch(logPlaybackFailure);
  }, [engine]);

  /**
   * Loads the current song again from the start of its resolution: a fresh
   * lease, and the fallback client retry with it.
   */
  const retry = useCallback(() => {
    if (trackId === null) return;
    loadedId.current = null;
    queryClient.removeQueries({ queryKey: leaseKey(quality.current, trackId), exact: true });
    setAttempt((n) => n + 1);
  }, [trackId]);

  /** The track mpv has, which the position belongs to once it is not null. */
  const loadedTrack = useCallback(() => inMpv.current, []);

  return {
    /** The playing song's stream, once mpv has it. */
    lease: streaming !== null && streaming.trackId === trackId ? streaming : null,
    heardId,
    loadedTrack,
    cue,
    startOver,
    play,
    pause,
    retry,
  };
}
