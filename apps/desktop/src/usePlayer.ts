import { useCallback, useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import {
  currentTrack,
  emptyQueue,
  sourceOf,
  peekNext,
  type QueueAction,
  queueReducer,
  restoredQueue,
  type RepeatMode,
  type StreamLease,
  type Thumbnail,
  type Track,
  type QueueState,
  type TrackId,
  type VideoId,
  isPlayable,
  playHistoryWeight,
  videoIdFromTrackId,
  songRadioId,
} from "@ymusic/core";
import { playerLogFailure, type QueueFrom, type QueuePosition, type SavedQueue } from "@ymusic/ipc";
import type { Rating } from "@ymusic/youtube/host";

import { engine as youtube } from "./engine.ts";
import { followShuffle } from "./followShuffle.ts";
import { errorMessage } from "./errors.ts";
import { leaseKey, leaseOptions } from "./leases.ts";
import { showSnackbar } from "@/lib/snackbar";
import { classifyFailure, failureMessage, type PlaybackFailure } from "./playbackFailure.ts";
import { queryClient } from "./query.ts";
import { resolveTrack } from "./resolve.ts";
import { followPlaylist } from "./useBrowse.ts";
import { usePlayback } from "./usePlayback.ts";
import { useRatings } from "./useRatings.ts";
import type { SettingsState } from "./useSettings.ts";
import { useLastPlayed } from "./useLastPlayed.ts";
import { useListenLog } from "./useListenLog.ts";
import { useStableHandler } from "./useStableHandler.ts";
import { useWatchHistory } from "./useWatchHistory.ts";

/** The `attempt` the Rust log gives the reload on another player client. */
const RETRY_ATTEMPT = 2;

/** A transport failure that has no user-visible consequence beyond not happening. */
function logPlaybackFailure(error: unknown): void {
  console.error("playback command failed", error);
}

/** A playing radio as changed in the radio builder: its new name and cover. */
export interface RadioEdit {
  title: string;
  thumbnails: Thumbnail[];
}

/**
 * Where a queue came from, so it can keep growing and be named under
 * "Playing from": a playlist still loading its later pages, a fixed list
 * such as an album, or a song radio (what YouTube Music starts when you
 * play a search result). A list that is a mix or radio names it in `radio`,
 * for the tuning chips above the queue. A list's `playlistId`, when it has
 * one, is what YouTube Music's shuffle shuffles.
 */
export type PlayFrom =
  | { kind: "playlist"; id: string; title: string }
  | {
      kind: "list";
      title: string;
      thumbnails?: Thumbnail[];
      radio?: string;
      playlistId?: string | null;
    }
  | { kind: "radio" };

/**
 * How a shuffle play started: shuffled here, in YouTube Music's order, here
 * after YouTube Music's failed, or not at all because another queue replaced
 * it while it waited.
 */
export type ShuffleStart = "local" | "youtube" | "fallback" | "overtaken";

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

/** The queue actions that shuffle, which fewer repeats weights. */
type ShuffleAction = Extract<
  QueueAction,
  { type: "setQueue" | "extend" | "replaceUpcoming" | "setShuffle" }
>;

/**
 * Joins the pure queue reducer to the real player: whenever the queue's current
 * track changes, resolve it to a lease and hand that to mpv.
 *
 * Resolution is deliberately kept asynchronous even though a local file could
 * be turned into a path synchronously. Wiring YouTube in later then means
 * swapping the resolver, not restructuring playback around a step that suddenly
 * became slow and fallible.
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
  /** The queue's source is still arriving, so autoplay waits for its real end. */
  const [filling, setFilling] = useState(false);
  /** Stops following the current source. Replaced on every new queue. */
  const unfollow = useRef<() => void>(() => {});
  /**
   * The YouTube playlist the queue was started from and the songs it gave,
   * so the queue shared with the account names it while one of those plays.
   */
  const source = useRef<{ playlistId: string; ids: Set<TrackId> } | null>(null);
  /** A track to load without playing it, as a resumed queue waits in the player bar. */
  const cued = useRef<TrackId | null>(null);
  /** Where to start a restored queue's song, until it plays. */
  const resumeAt = useRef<{ trackId: TrackId; ms: number } | null>(null);
  /**
   * What this device last made the account's server queue. Saved with the
   * queue, so the next launch can tell whether another device played since.
   */
  const [shared, setShared] = useState<SavedQueue["shared"]>(null);
  /** What the queue plays from, for "Playing from". Replaced with the queue. */
  const [playingFrom, setPlayingFrom] = useState<QueueFrom | null>(null);
  // Removing the last song empties the queue without a `clear`, and a song
  // added after that plays from nothing.
  if (queue.items.length === 0 && playingFrom !== null) setPlayingFrom(null);
  /** `playingFrom` for callbacks that finish after a request, such as {@link tune}. */
  const playingFromNow = useRef(playingFrom);
  useEffect(() => {
    playingFromNow.current = playingFrom;
  }, [playingFrom]);

  const track = currentTrack(queue);
  const trackId = track?.id ?? null;
  /**
   * Whether the current track came up by moving on through the queue, at its
   * end or on Next, rather than being picked. Only those are skipped for
   * being disliked: a song you chose yourself plays.
   */
  const cameUp = useRef(false);
  const ratings = useRatings(account);
  /** The current track, for answers that arrive after it may have changed. */
  const currentId = useEffectEvent(() => trackId);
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
  /**
   * Whether to pass over a track rather than play it. An effect event, so the
   * load effect does not rerun, and cancel its load, when a rating or the
   * setting changes. A track is played anyway when skipping would not move to
   * a different one, as on the last track or under repeat-one.
   */
  const skips = useEffectEvent((id: TrackId): boolean => {
    const videoId = videoIdFromTrackId(id);
    const disliked =
      settings.skipDisliked &&
      cameUp.current &&
      videoId !== null &&
      ratings.ratingOf(videoId) === "dislike";
    // A song that will not play is passed over even when picked.
    const dead = track?.id === id && unplayable(track);
    if ((!disliked && !dead) || skipped.current >= queue.order.length) return false;
    const landing = currentTrack(queueReducer(queue, { type: "next", reason: "user" }));
    return landing !== null && landing.id !== id;
  });
  /**
   * Says why a song you picked was passed over. One that came up on its own
   * goes quietly, as a disliked one does: its refusal was shown the first time.
   */
  const sayPassedOver = useEffectEvent(() => {
    if (cameUp.current || track === null || !unplayable(track)) return;
    const kind = track.availability === "unavailable" ? "unavailable" : "premium";
    showSnackbar({ message: failureMessage(kind, track.title, true) });
  });
  /** The last song that failed for good. Each failure is a new object, even for the same song. */
  const [failure, setFailure] = useState<PlaybackFailure | null>(null);
  /** Bumped by Retry, so the load effect runs again for the same track. */
  const [attempt, setAttempt] = useState(0);
  /**
   * Records a song that failed for good: the raw error goes to the log, and
   * the kind of failure to whatever tells the user.
   */
  const fail = useEffectEvent((id: TrackId, error: unknown) => {
    const message = errorMessage(error);
    console.error(`could not play ${id}`, error);
    void playerLogFailure(id, message).catch(logPlaybackFailure);
    markFailed();
    const landing = currentTrack(queueReducer(queue, { type: "next", reason: "user" }));
    const kind = classifyFailure(error, sourceOf(id) === "local" || navigator.onLine);
    if (kind === "premium") setPremiumOnly((known) => new Set(known).add(id));
    setFailure({
      trackId: id,
      kind,
      canSkip: landing !== null && landing.id !== id,
    });
  });
  /** The YouTube playlist `id` plays from, when the queue came from one and holds it. */
  const playlistOf = useCallback((id: TrackId) => {
    const from = source.current;
    return from?.ids.has(id) ? from.playlistId : null;
  }, []);
  useWatchHistory(trackId, state.status, position, settings.pauseWatchHistory, playlistOf);

  /**
   * Which track we last asked mpv to load. Without it, any re-render that
   * produces the same current track would reload and restart it.
   */
  const loadedId = useRef<TrackId | null>(null);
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
  useListenLog(
    track,
    heardId,
    state.status,
    state.durationMs,
    position,
    settings.keepListeningHistory,
  );
  const lastPlayed = useLastPlayed();
  /** For actions that shuffle: adds the listening history's weighting under fewer repeats. */
  const shuffled = useStableHandler((action: ShuffleAction): QueueAction =>
    settings.fewerRepeats && settings.keepListeningHistory
      ? { ...action, weight: playHistoryWeight(lastPlayed, Date.now(), heardId) }
      : action,
  );
  /** The lease mpv is playing, for the degraded badge and stats for nerds. */
  const [streaming, setStreaming] = useState<StreamLease | null>(null);

  /**
   * Read at resolve time, so a change reaches the next song without a reload.
   * The song playing keeps its stream; the ones after it resolve again, since
   * leases are kept per quality (`leases.ts`).
   */
  const quality = useRef(settings.audioQuality);
  useEffect(() => {
    quality.current = settings.audioQuality;
  }, [settings.audioQuality]);

  /** A cached lease while it is still usable, otherwise a fresh one. */
  const leaseFor = useCallback(
    (id: TrackId): Promise<StreamLease> =>
      queryClient.fetchQuery(leaseOptions(quality.current, id)),
    [],
  );

  useEffect(() => {
    if (trackId === null) {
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
    if (loadedId.current === trackId) return;
    if (skips(trackId)) {
      skipped.current++;
      sayPassedOver();
      dispatch({ type: "next", reason: "user" });
      return;
    }
    skipped.current = 0;
    loadedId.current = trackId;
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
      setInMpv(trackId);
      setStreaming(lease);
      if (!paused) await engine.play();
    })().catch((error: unknown) => {
      // Resolution happens before mpv is involved, so its failures have no
      // event stream to arrive on. Put them where the player's errors go.
      if (!cancelled) fail(trackId, error);
      else logPlaybackFailure(error);
    });

    return () => {
      // oxlint-disable-next-line react/immutability -- a local of the effect, never read in render
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- attempt reloads the track on Retry
  }, [trackId, attempt, engine, load, leaseFor, setInMpv]);

  // Hand mpv the next track while this one plays, so it opens it ahead of
  // time and goes on to it with no gap. Only once playing, so resolving it
  // never competes with the track the user is waiting for. Repeat-one keeps
  // reloading the same track, and a disliked track about to be skipped is
  // left out, or mpv would play it.
  const upcomingId = peekNext(queue)?.id ?? null;
  const playing = state.status === "playing";
  const audioQuality = settings.audioQuality;
  const upcomingVideo = upcomingId === null ? null : videoIdFromTrackId(upcomingId);
  const upcomingSkipped =
    unplayable(peekNext(queue)) ||
    (settings.skipDisliked &&
      upcomingVideo !== null &&
      ratings.ratingOf(upcomingVideo) === "dislike");
  const joinable = upcomingId !== null && upcomingId !== trackId && !upcomingSkipped;
  useEffect(() => {
    // Until mpv has the track, Rust would ignore a next meant to follow it.
    if (!playing || trackId === null || inMpv.current !== trackId) return;
    if (!joinable || upcomingId === null) {
      if (queued.current === null) return;
      queued.current = null;
      void engine.queueNext(trackId, null).catch(logPlaybackFailure);
      return;
    }
    // A change of quality resolves the next track again at the new one.
    const key = `${trackId}>${upcomingId}>${audioQuality}`;
    if (queued.current === key) return;
    let cancelled = false;
    void leaseFor(upcomingId)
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
  }, [playing, joinable, upcomingId, trackId, leaseFor, audioQuality, engine]);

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
        if (event.type !== "ended") return;
        // Repeat-one returns the same id, so the load effect would skip it.
        loadedId.current = null;
        cameUp.current = true;
        dispatch({ type: "next", reason: "trackEnded" });
      }),
    [engine],
  );

  // mpv went on to the appended track by itself. The queue moves to it with
  // nothing to load, and if its next track turns out to be a different one,
  // the load effect loads that over it.
  useEffect(
    () =>
      engine.subscribe((event) => {
        if (event.type !== "advanced") return;
        // The user picked another song while mpv was finishing this one. Its
        // load replaces what mpv started, so the queue stays on it.
        if (inMpv.current !== currentId()) return;
        setInMpv(event.trackId);
        loadedId.current = event.trackId;
        setStreaming(
          queryClient.getQueryData<StreamLease>(leaseKey(quality.current, event.trackId)) ?? null,
        );
        retried.current = null;
        queued.current = null;
        cameUp.current = true;
        dispatch({ type: "next", reason: "trackEnded" });
      }),
    [engine, setInMpv],
  );

  const stopFollowing = useCallback(() => {
    unfollow.current();
    unfollow.current = () => {};
    setFilling(false);
  }, []);

  /** Counts queues replaced, so a shuffle that arrives late can tell it was overtaken. */
  const replaced = useRef(0);

  /** Clearing or replacing the queue also stops it growing from its old source. */
  const send = useCallback(
    (action: QueueAction) => {
      if (action.type === "setQueue" || action.type === "clear") {
        replaced.current++;
        stopFollowing();
        setPlayingFrom(null);
      }
      if (action.type === "setQueue" || action.type === "jumpTo") cameUp.current = false;
      dispatch(action.type === "setQueue" ? shuffled(action) : action);
    },
    [stopFollowing, shuffled],
  );

  /**
   * Plays `tracks` from the song `id`. With a null `id` shuffle goes on and
   * picks the first song too, so fewer repeats weighs it like the rest.
   */
  const playTrack = useCallback(
    (tracks: Track[], id: TrackId | null, from?: PlayFrom) => {
      if (from?.kind === "radio") {
        const seed = tracks.find((t) => t.id === id);
        const videoId = seed ? videoIdFromTrackId(seed.id) : null;
        if (!seed || videoId === null || !isPlayable(seed)) return;
        send({ type: "setQueue", tracks: [seed], startIndex: 0 });
        setPlayingFrom({ title: `${seed.title} radio`, device: null, radio: songRadioId(videoId) });
        source.current = null;
        let stopped = false;
        unfollow.current = () => {
          stopped = true;
        };
        setFilling(true);
        void youtube
          .radio(videoId)
          .then((radio) => {
            if (!stopped) dispatch(shuffled({ type: "extend", tracks: radio }));
          })
          .catch((error: unknown) => console.error("could not start the song radio", error))
          .finally(() => {
            if (!stopped) setFilling(false);
          });
        return;
      }

      // Songs YouTube Music greys out stay on the page but out of the queue.
      // Play on an album that opens with one starts at the first song after it.
      const playable = tracks.filter(isPlayable);
      if (id === null) {
        if (playable.length === 0) return;
        // Shuffle first, so the queue is laid down shuffled.
        dispatch({ type: "setShuffle", shuffle: true });
        send({ type: "setQueue", tracks: playable, startIndex: "any" });
      } else {
        const clicked = Math.max(
          0,
          tracks.findIndex((t) => t.id === id),
        );
        const start = tracks.slice(clicked).find(isPlayable) ?? playable[0];
        if (start === undefined) return;
        send({ type: "setQueue", tracks: playable, startIndex: playable.indexOf(start) });
      }
      if (from?.kind === "playlist" || from?.kind === "list") {
        setPlayingFrom({
          title: from.title,
          device: null,
          ...(from.kind === "list" && from.thumbnails ? { thumbnails: from.thumbnails } : {}),
          ...(from.kind === "list" && from.radio ? { radio: from.radio } : {}),
          // A mix opened as a playlist (a tuned radio, or one of YouTube's
          // mixes) gets its chips and its edit button like one started here.
          ...(from.kind === "playlist" && from.id.startsWith("RD") ? { radio: from.id } : {}),
        });
      }
      if (from?.kind !== "playlist") {
        source.current = null;
        return;
      }
      const ids = new Set(tracks.map((t) => t.id));
      source.current = { playlistId: from.id, ids };
      // Whatever the page had when it was clicked is queued already; each
      // later page is added as it arrives, shuffled in if shuffle is on.
      let known = tracks.length;
      let done = false;
      let stop = () => {};
      const follow = (all: readonly Track[], loading: boolean) => {
        if (done) return;
        if (all.length > known) {
          const added = all.slice(known);
          for (const t of added) ids.add(t.id);
          dispatch(shuffled({ type: "extend", tracks: added.filter(isPlayable) }));
          known = all.length;
        }
        setFilling(loading);
        if (!loading) {
          done = true;
          stop();
        }
      };
      stop = followPlaylist(from.id, follow);
      // The first call is synchronous, before `stop` was assigned.
      if (done) stop();
      unfollow.current = () => {
        done = true;
        stop();
      };
    },
    [send, shuffled],
  );

  /**
   * Plays the radio of a tuning chip after the playing song, in place of
   * what was to come, and marks the chip as picked. A radio changed in the
   * builder (`edited`) becomes the mix the queue plays, with its own name,
   * cover and chips. `radio` is the radio the chip or edit belongs to: when
   * the queue has moved on to something else while the songs loaded,
   * nothing changes.
   */
  const tune = useCallback(
    (radio: string, playlistId: string, tracks: Track[], edited?: RadioEdit) => {
      if (playingFromNow.current?.radio !== radio) return;
      stopFollowing();
      dispatch(shuffled({ type: "replaceUpcoming", tracks }));
      setPlayingFrom((from) => {
        if (edited) {
          return {
            title: edited.title,
            device: null,
            radio: playlistId,
            ...(edited.thumbnails.length > 0 ? { thumbnails: edited.thumbnails } : {}),
          };
        }
        if (!from?.radio) return from;
        const { tuned: _, ...rest } = from;
        return playlistId === from.radio ? rest : { ...rest, tuned: playlistId };
      });
    },
    [stopFollowing, shuffled],
  );

  /**
   * Shuffle play. With YouTube Music's shuffle chosen and a list that is a
   * YouTube playlist, the queue is the server's order, fetched a page at a
   * time by `followShuffle`, with local shuffle off since the order is
   * shuffled already. Otherwise, or if YouTube's first page fails, the list
   * is shuffled here. Settles once the queue has started, saying how, so the
   * button can show it is waiting and the app can say when it fell back.
   */
  const shufflePlay = useCallback(
    async (tracks: Track[], from?: PlayFrom): Promise<ShuffleStart> => {
      const local = () => {
        const playable = tracks.filter(isPlayable);
        if (playable.length === 0) return;
        // Shuffle first, so the queue is laid down shuffled from a random start.
        dispatch({ type: "setShuffle", shuffle: true });
        playTrack(tracks, playable[Math.floor(Math.random() * playable.length)]!.id, from);
      };
      const playlistId =
        from?.kind === "playlist" ? from.id : from?.kind === "list" ? from.playlistId : null;
      if (settings.shuffleWith !== "youtube" || playlistId == null) {
        local();
        return "local";
      }

      const started = ++replaced.current;
      const first = await youtube.shuffle(playlistId).catch((error: unknown) => {
        console.error("could not get YouTube Music's shuffle", error);
        return null;
      });
      if (replaced.current !== started) return "overtaken";
      // Songs YouTube Music greys out stay out of the queue, as for Play.
      const opening = first?.tracks.filter(isPlayable) ?? [];
      if (first === null || opening.length === 0) {
        local();
        return "fallback";
      }

      dispatch({ type: "setShuffle", shuffle: false });
      send({ type: "setQueue", tracks: opening, startIndex: 0 });
      if (from?.kind === "playlist" || from?.kind === "list") {
        setPlayingFrom({
          title: from.title,
          device: null,
          ...(from.kind === "list" && from.thumbnails ? { thumbnails: from.thumbnails } : {}),
        });
      }
      const ids = new Set(opening.map((t) => t.id));
      source.current = { playlistId, ids };
      let stopped = false;
      unfollow.current = () => {
        stopped = true;
      };
      setFilling(true);
      void followShuffle(first, {
        more: (token) => youtube.shuffleMore(token),
        onPage: (page) => {
          const playable = page.filter(isPlayable);
          for (const t of playable) ids.add(t.id);
          if (playable.length > 0) dispatch({ type: "extend", tracks: playable });
        },
        stopped: () => stopped,
      }).then(() => {
        if (!stopped) setFilling(false);
      });
      return "youtube";
    },
    [settings.shuffleWith, send, playTrack],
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
      send({ type: "setQueue", tracks, startIndex: index });
      cued.current = first.id;
      source.current = playlistId ? { playlistId, ids: new Set(tracks.map((t) => t.id)) } : null;
      setPlayingFrom(queueFrom);
    },
    [send],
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
      stopFollowing();
      cameUp.current = false;
      dispatch({ type: "restore", queue: saved });
      cued.current = first.id;
      resumeAt.current = at?.trackId === first.id ? { trackId: first.id, ms: at.positionMs } : null;
      source.current = saved.source
        ? { playlistId: saved.source.playlistId, ids: new Set(saved.source.ids) }
        : null;
      setShared(saved.shared);
      setPlayingFrom(saved.from);
      return true;
    },
    [stopFollowing],
  );

  /** The YouTube playlist the queue was started from and the songs it gave, for saving. */
  const savedSource = useCallback((): SavedQueue["source"] => {
    const from = source.current;
    return from ? { playlistId: from.playlistId, ids: [...from.ids] } : null;
  }, []);

  // Once a YouTube song is playing, make it the account's queue, so YouTube
  // Music on other devices offers to resume it. Only once playing: a queue
  // resumed from elsewhere and still waiting here must not replace itself.
  const sharedId = useRef<TrackId | null>(null);
  const { learn, now } = ratings;
  useEffect(() => {
    // Once mpv plays it, a reload (a retry, or the song again) starts from the top.
    if (playing && trackId !== null && inMpv.current === trackId) resumeAt.current = null;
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
        // Disliked elsewhere since it was last seen here: it started, so skip
        // it now, unless the user has already moved on to another track.
        if (currentId() === trackId && skips(trackId)) {
          skipped.current++;
          dispatch({ type: "next", reason: "user" });
        }
      })
      .catch((error: unknown) => console.error("could not share the queue with YouTube", error));
  }, [playing, trackId, learn, now, account, playlistOf]);

  // Autoplay: once the queue is complete, ask YouTube Music what would follow
  // its last song, and keep that ready to play when the queue runs out.
  const seed = radioSeed(queue);
  const wantsSuggestions =
    autoplay &&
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
  }, [wantsSuggestions, seed]);

  // Turned off from the queue or the settings page alike.
  useEffect(() => {
    if (autoplay) return;
    askedSeed.current = null;
    dispatch({ type: "setSuggestions", tracks: [] });
  }, [autoplay]);
  const setAutoplay = useCallback((on: boolean) => update({ autoplay: on }), [update]);

  const play = useCallback(() => {
    wantsPaused.current = false;
    void engine.play().catch(logPlaybackFailure);
  }, [engine]);
  const pause = useCallback(() => {
    wantsPaused.current = true;
    void engine.pause().catch(logPlaybackFailure);
  }, [engine]);

  const toggle = useCallback(() => {
    if (state.status === "playing") pause();
    else play();
  }, [play, pause, state.status]);

  const next = useCallback(() => {
    cameUp.current = true;
    dispatch({ type: "next", reason: "user" });
  }, []);

  /**
   * Loads the current song again from the start of its resolution: a fresh
   * lease, and the fallback client retry with it.
   */
  const retry = useCallback(() => {
    if (trackId === null) return;
    loadedId.current = null;
    queryClient.removeQueries({ queryKey: leaseKey(quality.current, trackId), exact: true });
    cameUp.current = false;
    setAttempt((n) => n + 1);
  }, [trackId]);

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
  /** The track mpv has, which `position` belongs to once it is not null. */
  const loadedTrack = useCallback(() => inMpv.current, []);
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
    dispatch: send as React.Dispatch<QueueAction>,
    filling,
    autoplay,
    setAutoplay,
    track,
    /** The playing song's stream, once mpv has it. */
    lease: streaming !== null && streaming.trackId === trackId ? streaming : null,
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
