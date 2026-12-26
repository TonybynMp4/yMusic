import { useCallback, useEffect, useRef, useState, type Dispatch } from "react";
import {
  isPlayable,
  type QueueAction,
  type QueueState,
  songRadioId,
  type Thumbnail,
  type Track,
  type TrackId,
  videoIdFromTrackId,
} from "@ymusic/core";
import type { QueueFrom, SavedQueue, Settings } from "@ymusic/ipc";

import { engine as youtube } from "./engine.ts";
import { followShuffle } from "./followShuffle.ts";
import { followPlaylist } from "./useBrowse.ts";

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

/** The queue actions that shuffle, which fewer repeats weights. */
export type ShuffleAction = Extract<
  QueueAction,
  { type: "setQueue" | "extend" | "replaceUpcoming" | "setShuffle" }
>;

/**
 * Starts queues and remembers where each came from: its name for "Playing
 * from", the playlist it is shared as, and the source that keeps adding to
 * it. `shuffled` readies an action that shuffles, see {@link ShuffleAction}.
 * `dispatch` and `shuffled` must keep their identity.
 */
export function useQueueSource(
  queue: QueueState,
  dispatch: Dispatch<QueueAction>,
  shuffled: (action: ShuffleAction) => QueueAction,
  shuffleWith: Settings["shuffleWith"],
) {
  /** The queue's source is still arriving, so autoplay waits for its real end. */
  const [filling, setFilling] = useState(false);
  /** Stops following the current source. Replaced on every new queue. */
  const unfollow = useRef<() => void>(() => {});
  /**
   * The YouTube playlist the queue was started from and the songs it gave,
   * so the queue shared with the account names it while one of those plays.
   */
  const source = useRef<{ playlistId: string; ids: Set<TrackId> } | null>(null);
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

  /** The YouTube playlist `id` plays from, when the queue came from one and holds it. */
  const playlistOf = useCallback((id: TrackId) => {
    const from = source.current;
    return from?.ids.has(id) ? from.playlistId : null;
  }, []);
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
      dispatch(action.type === "setQueue" ? shuffled(action) : action);
    },
    [stopFollowing, dispatch, shuffled],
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
    [send, dispatch, shuffled],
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
    [stopFollowing, dispatch, shuffled],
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
      // A null id shuffles and picks the first song, weighed under fewer repeats.
      const local = () => playTrack(tracks, null, from);
      const playlistId =
        from?.kind === "playlist" ? from.id : from?.kind === "list" ? from.playlistId : null;
      if (shuffleWith !== "youtube" || playlistId == null) {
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
    [shuffleWith, send, dispatch, playTrack],
  );

  /** As {@link send}'s `setQueue`, for a queue resumed from another device. */
  const cue = useCallback(
    (tracks: Track[], index: number, playlistId: string | null, queueFrom: QueueFrom | null) => {
      send({ type: "setQueue", tracks, startIndex: index });
      source.current = playlistId ? { playlistId, ids: new Set(tracks.map((t) => t.id)) } : null;
      setPlayingFrom(queueFrom);
    },
    [send],
  );

  /** Puts back a queue saved by an earlier run. */
  const restore = useCallback(
    (saved: SavedQueue) => {
      stopFollowing();
      dispatch({ type: "restore", queue: saved });
      source.current = saved.source
        ? { playlistId: saved.source.playlistId, ids: new Set(saved.source.ids) }
        : null;
      setPlayingFrom(saved.from);
    },
    [stopFollowing, dispatch],
  );

  /** The YouTube playlist the queue was started from and the songs it gave, for saving. */
  const savedSource = useCallback((): SavedQueue["source"] => {
    const from = source.current;
    return from ? { playlistId: from.playlistId, ids: [...from.ids] } : null;
  }, []);

  return {
    filling,
    playingFrom,
    playlistOf,
    savedSource,
    send,
    playTrack,
    tune,
    shufflePlay,
    cue,
    restore,
  };
}
