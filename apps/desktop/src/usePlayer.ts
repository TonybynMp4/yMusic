import { useCallback, useReducer, useRef, useState } from "react";
import {
  currentTrack,
  emptyQueue,
  isPlayable,
  peekNext,
  playHistoryWeight,
  type QueueAction,
  queueReducer,
  type RepeatMode,
  restoredQueue,
  sourceOf,
  type Track,
  type TrackId,
  type VideoId,
  videoIdFromTrackId,
} from "@ymusic/core";
import { playerLogFailure, type QueueFrom, type QueuePosition, type SavedQueue } from "@ymusic/ipc";
import type { Rating } from "@ymusic/youtube/host";

import { showSnackbar } from "@/lib/snackbar";
import { errorMessage } from "./errors.ts";
import {
  classifyFailure,
  failureMessage,
  logPlaybackFailure,
  type PlaybackFailure,
} from "./playbackFailure.ts";
import { useAutoplay } from "./useAutoplay.ts";
import { useLastPlayed } from "./useLastPlayed.ts";
import { useListenLog } from "./useListenLog.ts";
import { usePlayback } from "./usePlayback.ts";
import { type ShuffleAction, useQueueSource } from "./useQueueSource.ts";
import { useRatings } from "./useRatings.ts";
import type { SettingsState } from "./useSettings.ts";
import { useShareQueue } from "./useShareQueue.ts";
import { useStableHandler } from "./useStableHandler.ts";
import { useTrackLoader } from "./useTrackLoader.ts";
import { useWatchHistory } from "./useWatchHistory.ts";

/**
 * Joins the pure queue reducer to the real player. What to play is decided
 * here, such as passing over a disliked song. `useQueueSource` starts queues
 * and keeps them growing, `useTrackLoader` keeps mpv on the current track,
 * `useAutoplay` finds what follows the queue, and `useShareQueue` saves it to
 * the account.
 *
 * `account` is the signed-in account's name, which the saved ratings belong to.
 */
export function usePlayer(
  { settings, update }: SettingsState,
  account: string | null,
  savedVolume: number,
) {
  const [queue, dispatch] = useReducer(queueReducer, emptyQueue);
  const { state, position, engine, load, markFailed } = usePlayback();
  /**
   * The slider position in 0..1. Held here rather than in the player bar
   * because the OS can set it too, from the MPRIS volume control. It starts
   * at the saved volume, which Rust has already given mpv.
   */
  const [volume, setVolumeState] = useState(savedVolume);
  /** On by default, as in YouTube Music: when the queue runs out, its suggestions play on. */
  const autoplay = settings.autoplay;
  const track = currentTrack(queue);
  const trackId = track?.id ?? null;
  /**
   * Whether the current track came up by moving on through the queue, at its
   * end or on Next, rather than being picked. Only those are skipped for
   * being disliked: a song you chose yourself plays.
   */
  const cameUp = useRef(false);
  /** Counts songs picked, so one picked again while it plays starts a new play in the histories. */
  const [picks, setPicks] = useState(0);
  const ratings = useRatings(account);
  /** Tracks skipped in a row, so a queue of only disliked songs stops after one pass. */
  const skipped = useRef(0);
  /** Songs YouTube refused as Premium-only this session, passed over from then on. */
  const [premiumOnly, setPremiumOnly] = useState<ReadonlySet<TrackId>>(() => new Set());
  // Signing in, or into another account, may bring Premium: try them all again.
  const [premiumFor, setPremiumFor] = useState(account);
  if (premiumFor !== account) {
    setPremiumFor(account);
    setPremiumOnly(new Set());
  }
  /**
   * A song that will not play: greyed out where it was queued from, or
   * refused as Premium-only since.
   */
  const unplayable = (candidate: Track | null): boolean =>
    candidate !== null && (!isPlayable(candidate) || premiumOnly.has(candidate.id));
  /** Whether moving on from `id` lands on another song. Not on the last track or under repeat-one. */
  const canSkip = (id: TrackId): boolean => {
    const landing = currentTrack(queueReducer(queue, { type: "next", reason: "user" }));
    return landing !== null && landing.id !== id;
  };
  /**
   * Whether to pass over a track rather than play it. A track is played
   * anyway when skipping would not move to a different one.
   */
  const skips = (id: TrackId): boolean => {
    const videoId = videoIdFromTrackId(id);
    const disliked =
      settings.skipDisliked &&
      cameUp.current &&
      videoId !== null &&
      ratings.ratingOf(videoId) === "dislike";
    // A song that will not play is passed over even when picked.
    const dead = track?.id === id && unplayable(track);
    if ((!disliked && !dead) || skipped.current >= queue.order.length) return false;
    return canSkip(id);
  };
  /**
   * Says why a song you picked was passed over. One that came up on its own
   * goes quietly, as a disliked one does: its refusal was shown the first time.
   */
  const sayPassedOver = () => {
    if (cameUp.current || track === null || !unplayable(track)) return;
    const kind = track.availability === "unavailable" ? "unavailable" : "premium";
    showSnackbar({ message: failureMessage(kind, track.title, true) });
  };
  const passOver = (id: TrackId): boolean => {
    if (!skips(id)) {
      skipped.current = 0;
      return false;
    }
    skipped.current++;
    sayPassedOver();
    dispatch({ type: "next", reason: "user" });
    return true;
  };
  /** The last song that failed for good. Each failure is a new object, even for the same song. */
  const [failure, setFailure] = useState<PlaybackFailure | null>(null);
  /**
   * Records a song that failed for good: the raw error goes to the log, and
   * the kind of failure to whatever tells the user.
   */
  const fail = (id: TrackId, error: unknown) => {
    const message = errorMessage(error);
    console.error(`could not play ${id}`, error);
    void playerLogFailure(id, message).catch(logPlaybackFailure);
    markFailed();
    const kind = classifyFailure(error, sourceOf(id) === "local" || navigator.onLine);
    if (kind === "premium") setPremiumOnly((known) => new Set(known).add(id));
    setFailure({ trackId: id, kind, canSkip: canSkip(id) });
  };

  const playing = state.status === "playing";
  const upcoming = peekNext(queue);
  const upcomingVideo = upcoming === null ? null : videoIdFromTrackId(upcoming.id);
  // One about to be skipped is not handed to mpv, or mpv would play it.
  const upcomingSkipped =
    unplayable(upcoming) ||
    (settings.skipDisliked &&
      upcomingVideo !== null &&
      ratings.ratingOf(upcomingVideo) === "dislike");
  const {
    lease,
    heardId,
    loadedTrack,
    cue: cueTrack,
    startOver,
    play,
    pause,
    retry: reload,
  } = useTrackLoader({
    engine,
    load,
    playing,
    trackId,
    nextId: upcoming === null || upcomingSkipped ? null : upcoming.id,
    audioQuality: settings.audioQuality,
    passOver,
    onFailed: fail,
    onAdvance: () => {
      // Repeat-one stays on this song because you asked for it, so it is not
      // skipped for being disliked.
      cameUp.current = queue.repeat !== "one";
      dispatch({ type: "next", reason: "trackEnded" });
    },
  });
  const lastPlayed = useLastPlayed();
  /** For actions that shuffle: adds the listening history's weighting under fewer repeats. */
  const shuffled = useStableHandler((action: ShuffleAction): QueueAction =>
    settings.fewerRepeats && settings.keepListeningHistory
      ? { ...action, weight: playHistoryWeight(lastPlayed, Date.now(), heardId) }
      : action,
  );
  /** Starting a queue or jumping within it is picking a song, which plays from the top. */
  const dispatchPicks = useCallback(
    (action: QueueAction) => {
      if (action.type === "setQueue" || action.type === "jumpTo") {
        cameUp.current = false;
        setPicks((n) => n + 1);
        startOver();
      }
      dispatch(action);
    },
    [startOver],
  );
  const {
    filling,
    playingFrom,
    playlistOf,
    savedSource,
    send,
    playTrack,
    tune,
    shufflePlay,
    cue: cueSource,
    restore: restoreSource,
  } = useQueueSource(queue, dispatchPicks, shuffled, settings.shuffleWith);
  useWatchHistory(trackId, state.status, position, settings.pauseWatchHistory, playlistOf, picks);

  useListenLog(
    track,
    heardId,
    state.status,
    state.durationMs,
    position,
    settings.keepListeningHistory,
    picks,
  );
  const [shared, setShared] = useShareQueue(
    trackId,
    playing,
    account,
    ratings,
    playlistOf,
    // Disliked elsewhere since it was last seen here: it started, so skip it now.
    (id) => {
      if (!skips(id)) return;
      skipped.current++;
      dispatch({ type: "next", reason: "user" });
    },
  );

  /**
   * Queues `tracks` at `index` without playing, for a queue resumed from
   * another device. `playlistId` is the playlist it plays, if any, and
   * `queueFrom` what it is named and where it was left.
   */
  const cue = useCallback(
    (tracks: Track[], index: number, playlistId: string | null, queueFrom: QueueFrom | null) => {
      const first = tracks[index];
      if (!first) return;
      cueSource(tracks, index, playlistId, queueFrom);
      cueTrack(first.id, null);
    },
    [cueSource, cueTrack],
  );

  /**
   * Puts back a queue saved by an earlier run, paused on its song, at
   * `at` when that is the same song. False when the saved queue does
   * not hold together, so the caller can fall back to something else.
   */
  const restore = useCallback(
    (saved: SavedQueue, at: QueuePosition | null) => {
      const restored = restoredQueue(saved);
      const first = restored && currentTrack(restored);
      if (!first) return false;
      cameUp.current = false;
      restoreSource(saved);
      cueTrack(first.id, at?.trackId === first.id ? at.positionMs : null);
      setShared(saved.shared);
      return true;
    },
    [restoreSource, cueTrack, setShared],
  );

  useAutoplay(queue, filling, autoplay, dispatch);
  const setAutoplay = useCallback((on: boolean) => update({ autoplay: on }), [update]);

  const toggle = useCallback(() => {
    if (playing) pause();
    else play();
  }, [play, pause, playing]);

  const next = useCallback(() => {
    cameUp.current = true;
    dispatch({ type: "next", reason: "user" });
  }, []);

  /** Loads the current song again, whatever is thought of it: Retry is picking it. */
  const retry = useCallback(() => {
    cameUp.current = false;
    reload();
  }, [reload]);

  /**
   * Restarting rather than going back is what every other player does once you
   * are a few seconds into a track, and it is what the hardware previous key
   * is usually meant to do.
   */
  const previous = useCallback(() => {
    if (position.get() > 3000) {
      void engine.seek(0);
      return;
    }
    cameUp.current = false;
    dispatch({ type: "previous" });
  }, [engine, position]);

  const videoId = trackId === null ? null : videoIdFromTrackId(trackId);
  const sendRating = ratings.rate;
  /**
   * Rates a song. Disliking the one playing also skips it, as YouTube Music
   * does; any other song is only rated.
   */
  const rate = useCallback(
    (song: VideoId, value: Rating) => {
      if (song === videoId && value === "dislike") next();
      return sendRating(song, value);
    },
    [videoId, next, sendRating],
  );

  // The core only sends the new position once mpv lands the seek, so until
  // then the bar would fall back to where the song was.
  const seek = useCallback(
    (positionMs: number) => {
      position.set(Math.max(0, Math.round(positionMs)));
      void engine.seek(positionMs);
    },
    [engine, position],
  );
  const setVolume = useCallback(
    (fraction: number) => {
      const clamped = Math.min(1, Math.max(0, fraction));
      setVolumeState(clamped);
      void engine.setVolume(clamped).catch(logPlaybackFailure);
    },
    [engine],
  );
  const setRepeat = useCallback(
    (repeat: RepeatMode) => dispatch({ type: "setRepeat", repeat }),
    [],
  );
  const setShuffle = useCallback(
    (shuffle: boolean) => dispatch(shuffled({ type: "setShuffle", shuffle })),
    [shuffled],
  );

  return {
    queue,
    dispatch: send,
    filling,
    autoplay,
    setAutoplay,
    track,
    lease,
    playback: state,
    failure,
    retry,
    position,
    loadedTrack,
    volume,
    playTrack,
    tune,
    shufflePlay,
    cue,
    restore,
    playingFrom,
    shared,
    savedSource,
    play,
    pause,
    toggle,
    next,
    previous,
    seek,
    setVolume,
    setRepeat,
    setShuffle,
    ratingOf: ratings.ratingOf,
    rate,
  };
}
