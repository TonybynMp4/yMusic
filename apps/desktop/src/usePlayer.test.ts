// @vitest-environment jsdom
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PlaybackEngine,
  type PlaybackEvent,
  type StreamLease,
  type Track,
  trackIdForVideo,
  type TrackId,
  type VideoId,
} from "@ymusic/core";
import type { SavedQueue, Settings } from "@ymusic/ipc";

import type { engine as realEngine } from "./engine.ts";
import { queryClient } from "./query.ts";
import { renderWithQuery } from "./testing.tsx";
import type { followPlaylist } from "./useBrowse.ts";
import { usePlayer } from "./usePlayer.ts";

type YouTube = typeof realEngine;

const mpv = vi.hoisted(() => ({
  load: vi.fn<PlaybackEngine["load"]>(),
  queueNext: vi.fn<PlaybackEngine["queueNext"]>(),
  play: vi.fn<PlaybackEngine["play"]>(),
  pause: vi.fn<PlaybackEngine["pause"]>(),
  seek: vi.fn<PlaybackEngine["seek"]>(),
  setVolume: vi.fn<PlaybackEngine["setVolume"]>(),
  stop: vi.fn<PlaybackEngine["stop"]>(),
  listeners: new Set<(event: PlaybackEvent) => void>(),
}));
const youtube = vi.hoisted(() => ({
  resolve: vi.fn<YouTube["resolve"]>(),
  radio: vi.fn<YouTube["radio"]>(),
  shuffle: vi.fn<YouTube["shuffle"]>(),
  shuffleMore: vi.fn<YouTube["shuffleMore"]>(),
  shareQueue: vi.fn<YouTube["shareQueue"]>(),
  played: vi.fn<YouTube["played"]>(),
  rate: vi.fn<YouTube["rate"]>(),
}));
const follow = vi.hoisted(() => vi.fn<typeof followPlaylist>());
const showSnackbar = vi.hoisted(() => vi.fn<(snackbar: { message: string }) => void>());
const logged = vi.hoisted(() => vi.fn<(id: string, message: string) => Promise<void>>());

vi.mock("./engine.ts", () => ({ engine: youtube }));
vi.mock("./useBrowse.ts", () => ({ followPlaylist: follow }));
vi.mock("@/lib/snackbar", () => ({ showSnackbar }));
vi.mock("@ymusic/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ymusic/ipc")>()),
  MpvPlaybackEngine: class {
    load = mpv.load;
    queueNext = mpv.queueNext;
    play = mpv.play;
    pause = mpv.pause;
    seek = mpv.seek;
    setVolume = mpv.setVolume;
    stop = mpv.stop;
    subscribe(listener: (event: PlaybackEvent) => void) {
      mpv.listeners.add(listener);
      return () => void mpv.listeners.delete(listener);
    }
  },
  playerLogFailure: logged,
  historyLastPlayed: () => Promise.resolve({}),
  historyRecord: () => Promise.resolve(),
}));

const video = (n: number) => `video${String(n).padStart(6, "0")}` as VideoId;
const id = (n: number): TrackId => trackIdForVideo(video(n));
const song = (n: number, extra: Partial<Track> = {}): Track =>
  ({
    id: id(n),
    title: `Song ${n}`,
    artists: [],
    album: null,
    durationMs: 200_000,
    thumbnails: [],
    availability: "available",
    ...extra,
  }) as Track;
const songs = (...ns: number[]) => ns.map((n) => song(n));
const lease = (videoId: VideoId, client = "WEB"): StreamLease =>
  ({
    trackId: trackIdForVideo(videoId),
    url: `https://stream/${videoId}/${client}`,
    expiresAt: Date.now() + 6 * 60 * 60 * 1000,
    playerClient: client,
    degraded: null,
  }) as StreamLease;

const defaults = {
  autoplay: false,
  audioQuality: "high",
  skipDisliked: false,
  pauseWatchHistory: true,
  keepListeningHistory: false,
  fewerRepeats: false,
  shuffleWith: "device",
} as unknown as Settings;

function render(settings: Partial<Settings> = {}, account: string | null = "me") {
  const update = vi.fn<(changes: Partial<Settings>) => void>();
  const view = renderWithQuery(
    (props: { settings: Partial<Settings>; account: string | null }) =>
      usePlayer(
        { settings: { ...defaults, ...props.settings }, update } as unknown as Parameters<
          typeof usePlayer
        >[0],
        props.account,
        0.5,
      ),
    { initialProps: { settings, account } },
  );
  return { ...view, update, player: () => view.result.current };
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
/** Runs `change`, then everything it started. */
const run = async (change: () => void) => {
  act(change);
  await settle();
};
const emit = (event: PlaybackEvent) =>
  run(() => {
    for (const listener of mpv.listeners) listener(event);
  });
const playing = () => emit({ type: "status", status: "playing" });
/** What mpv was asked to load, in order. */
const loads = () => mpv.load.mock.calls.map(([given]) => given.trackId);
const queueIds = (player: ReturnType<typeof usePlayer>) =>
  player.queue.order.map((i) => player.queue.items[i]!.id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  localStorage.clear();
  queryClient.clear();
  mpv.listeners.clear();
  for (const call of [
    mpv.load,
    mpv.queueNext,
    mpv.play,
    mpv.pause,
    mpv.seek,
    mpv.setVolume,
    mpv.stop,
  ]) {
    call.mockReset().mockResolvedValue(undefined);
  }
  youtube.resolve.mockReset().mockImplementation((videoId) => Promise.resolve(lease(videoId)));
  youtube.radio.mockReset().mockResolvedValue([]);
  youtube.shuffle.mockReset();
  youtube.shuffleMore.mockReset();
  youtube.shareQueue.mockReset().mockResolvedValue(null);
  youtube.played.mockReset().mockResolvedValue(null);
  youtube.rate.mockReset().mockResolvedValue(undefined);
  follow.mockReset().mockReturnValue(() => {});
  showSnackbar.mockReset();
  logged.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("loading songs", () => {
  it("resolves the picked song, loads it and plays it", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    expect(loads()).toEqual([id(1)]);
    expect(mpv.load).toHaveBeenCalledWith(
      expect.objectContaining({ trackId: id(1) }),
      false,
      undefined,
      undefined,
    );
    expect(mpv.play).toHaveBeenCalledTimes(1);
    expect(player().lease?.trackId).toBe(id(1));
    expect(player().loadedTrack()).toBe(id(1));
  });

  it("starts the song over when it is picked while already current", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => player().pause());
    mpv.play.mockClear();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    expect(loads()).toEqual([id(1), id(1)]);
    expect(mpv.load.mock.calls[1]?.[1]).toBe(false);
    expect(mpv.play).toHaveBeenCalledTimes(1);
    await run(() => player().dispatch({ type: "jumpTo", trackId: id(1) }));
    expect(loads()).toEqual([id(1), id(1), id(1)]);
  });

  it("reports a new play when the song playing is picked again", async () => {
    const { player } = render({ pauseWatchHistory: false });
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    expect(youtube.played).toHaveBeenCalledTimes(1);
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    expect(youtube.played).toHaveBeenCalledTimes(2);
    await run(() => player().pause());
    await emit({ type: "status", status: "paused" });
    await playing();
    expect(youtube.played).toHaveBeenCalledTimes(2);
  });

  it("drops a stream that resolves after the user moved on", async () => {
    let answer: (value: StreamLease) => void = () => {};
    youtube.resolve.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => player().next());
    await run(() => answer(lease(video(1))));
    expect(loads()).toEqual([id(2)]);
  });

  it("stays paused when paused while the stream resolved", async () => {
    let answer: (value: StreamLease) => void = () => {};
    youtube.resolve.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1)));
    await run(() => player().pause());
    await run(() => answer(lease(video(1))));
    expect(mpv.load.mock.calls[0]?.[1]).toBe(true);
    expect(mpv.play).not.toHaveBeenCalled();
  });

  it("stops mpv when the queue empties, and only if it had a song", async () => {
    const { player } = render();
    await run(() => player().dispatch({ type: "clear" }));
    expect(mpv.stop).not.toHaveBeenCalled();
    await run(() => player().playTrack(songs(1), id(1)));
    await run(() => player().dispatch({ type: "remove", trackId: id(1) }));
    expect(mpv.stop).toHaveBeenCalledTimes(1);
    expect(player().loadedTrack()).toBeNull();
    expect(player().lease).toBeNull();
  });

  it("restarts the song on Previous once it is a few seconds in", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(2)));
    await emit({ type: "position", positionMs: 5000, durationMs: 200_000 });
    await run(() => player().previous());
    expect(mpv.seek).toHaveBeenCalledWith(0);
    await emit({ type: "position", positionMs: 1000, durationMs: 200_000 });
    await run(() => player().previous());
    expect(player().track?.id).toBe(id(1));
  });
});

describe("the next song", () => {
  it("is handed to mpv once the current one plays, and not before", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    expect(mpv.queueNext).not.toHaveBeenCalled();
    await playing();
    expect(mpv.queueNext.mock.calls).toEqual([
      [id(1), expect.objectContaining({ trackId: id(2) })],
    ]);
  });

  it("is taken back when nothing follows any more", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    await run(() => player().dispatch({ type: "remove", trackId: id(2) }));
    expect(mpv.queueNext).toHaveBeenLastCalledWith(id(1), null);
  });

  it("is taken back under repeat-one, which plays the same song again", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    await run(() => player().setRepeat("one"));
    expect(mpv.queueNext).toHaveBeenLastCalledWith(id(1), null);
    expect(mpv.queueNext).toHaveBeenCalledTimes(2);
  });

  it("is resolved again at a new quality", async () => {
    const { player, rerender } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    await run(() => rerender({ settings: { audioQuality: "low" }, account: "me" }));
    expect(youtube.resolve).toHaveBeenLastCalledWith(video(2), { quality: "low" });
    expect(mpv.queueNext).toHaveBeenCalledTimes(2);
    expect(loads()).toEqual([id(1)]);
  });

  it("becomes the current one, without a load, when mpv goes on to it", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    await playing();
    await emit({ type: "advanced", trackId: id(2) });
    expect(player().track?.id).toBe(id(2));
    expect(player().lease?.trackId).toBe(id(2));
    expect(player().loadedTrack()).toBe(id(2));
    expect(loads()).toEqual([id(1)]);
    expect(mpv.queueNext).toHaveBeenLastCalledWith(
      id(2),
      expect.objectContaining({ trackId: id(3) }),
    );
  });

  it("does not take over a song picked while mpv was finishing", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    await playing();
    youtube.resolve.mockImplementation(() => new Promise(() => {}));
    await run(() => player().dispatch({ type: "jumpTo", trackId: id(3) }));
    await emit({ type: "advanced", trackId: id(2) });
    expect(player().track?.id).toBe(id(3));
  });

  it.each(["advanced", "ended"] as const)(
    "does not take over the current song picked again just before mpv %s",
    async (type) => {
      const { player } = render();
      await run(() => player().playTrack(songs(1, 2), id(1)));
      await playing();
      queryClient.clear();
      youtube.resolve.mockImplementation(
        (videoId) => new Promise((resolve) => setTimeout(() => resolve(lease(videoId)), 1000)),
      );
      await run(() => player().dispatch({ type: "jumpTo", trackId: id(1) }));
      await emit({ type, trackId: type === "advanced" ? id(2) : id(1) });
      expect(player().track?.id).toBe(id(1));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(loads()).toEqual([id(1), id(1)]);
      await emit({ type: "ended", trackId: id(1) });
      expect(player().track?.id).toBe(id(2));
    },
  );

  it("follows on again after a picked song fails to load", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    await playing();
    youtube.resolve.mockRejectedValueOnce(new Error("no stream"));
    await run(() => player().dispatch({ type: "jumpTo", trackId: id(3) }));
    expect(player().failure?.trackId).toBe(id(3));
    await run(() => player().dispatch({ type: "jumpTo", trackId: id(1) }));
    await emit({ type: "ended", trackId: id(1) });
    expect(player().track?.id).toBe(id(2));
  });

  it("loads when the current one ends", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(2)]);
  });

  it("is the same one again under repeat-one", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => player().setRepeat("one"));
    await emit({ type: "ended", trackId: id(1) });
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1), id(1)]);
    expect(mpv.play).toHaveBeenCalledTimes(3);
    await run(() => player().setRepeat("off"));
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1), id(1), id(2)]);
  });

  it("is the same one again when repeat-all has only one song", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1)));
    await run(() => player().setRepeat("all"));
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1)]);
  });

  it("is loaded over what mpv went on to when repeat-one came on too late", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await playing();
    await run(() => player().setRepeat("one"));
    await emit({ type: "advanced", trackId: id(2) });
    expect(player().track?.id).toBe(id(1));
    expect(loads()).toEqual([id(1), id(1)]);
  });

  it("is loaded once when the queue holds the same song twice in a row", async () => {
    const { player } = render();
    await run(() => player().dispatch({ type: "setQueue", tracks: songs(1, 1), startIndex: 0 }));
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1)]);
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1)]);
    expect(player().track).toBeNull();
  });
});

describe("a song that fails", () => {
  it("is tried once on another player client, then reported", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    youtube.resolve.mockImplementation((videoId) => Promise.resolve(lease(videoId, "TV")));
    await emit({ type: "error", trackId: id(1), message: "403" });
    expect(youtube.resolve).toHaveBeenLastCalledWith(video(1), { refused: "WEB", quality: "high" });
    expect(mpv.load).toHaveBeenLastCalledWith(
      expect.objectContaining({ playerClient: "TV" }),
      false,
      undefined,
      2,
    );
    expect(player().lease?.playerClient).toBe("TV");
    expect(player().failure).toBeNull();
    await emit({ type: "error", trackId: id(1), message: "403" });
    expect(mpv.load).toHaveBeenCalledTimes(2);
    expect(player().failure).toMatchObject({ trackId: id(1), canSkip: true });
    expect(logged).toHaveBeenCalledWith(id(1), "403");
  });

  it("stays paused through its retry", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1)));
    await run(() => player().pause());
    mpv.play.mockClear();
    await emit({ type: "error", trackId: id(1), message: "403" });
    expect(mpv.load.mock.calls[1]?.[1]).toBe(true);
    expect(mpv.play).not.toHaveBeenCalled();
  });

  it("is reported when its stream does not resolve, and loads again on Retry", async () => {
    youtube.resolve.mockRejectedValueOnce(new Error("no stream"));
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1)));
    expect(player().failure).toMatchObject({ trackId: id(1), canSkip: false });
    expect(player().playback.status).toBe("idle");
    expect(loads()).toEqual([]);
    await run(() => player().retry());
    expect(loads()).toEqual([id(1)]);
  });

  it("ignores an error for a song no longer loaded", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => player().next());
    await emit({ type: "error", trackId: id(1), message: "403" });
    expect(loads()).toEqual([id(1), id(2)]);
    expect(player().failure).toBeNull();
  });
});

describe("skipping", () => {
  const disliked = (n: number) =>
    localStorage.setItem(
      "ymusic.ratings",
      JSON.stringify({ account: "me", ratings: [[video(n), "dislike"]] }),
    );

  it("passes over a disliked song that comes up, but plays it when picked", async () => {
    disliked(2);
    const { player } = render({ skipDisliked: true });
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    await playing();
    expect(mpv.queueNext).not.toHaveBeenCalled();
    await run(() => player().next());
    expect(player().track?.id).toBe(id(3));
    await run(() => player().dispatch({ type: "jumpTo", trackId: id(2) }));
    expect(loads()).toEqual([id(1), id(3), id(2)]);
  });

  it("repeats a disliked song you picked under repeat-one", async () => {
    disliked(2);
    const { player } = render({ skipDisliked: true });
    await run(() => player().playTrack(songs(1, 2, 3), id(2)));
    await run(() => player().setRepeat("one"));
    await emit({ type: "ended", trackId: id(2) });
    await emit({ type: "ended", trackId: id(2) });
    expect(loads()).toEqual([id(2), id(2), id(2)]);
    await run(() => player().setRepeat("off"));
    await emit({ type: "ended", trackId: id(2) });
    expect(player().track?.id).toBe(id(3));
  });

  it("repeats a song that came up before skipping disliked ones was turned on", async () => {
    disliked(2);
    const { player, rerender } = render({ skipDisliked: false });
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    await run(() => player().next());
    await run(() => player().setRepeat("one"));
    await run(() => rerender({ settings: { skipDisliked: true }, account: "me" }));
    await emit({ type: "ended", trackId: id(2) });
    expect(loads()).toEqual([id(1), id(2), id(2)]);
  });

  it("passes over an unavailable song and says so when it was picked", async () => {
    const { player } = render();
    await run(() =>
      player().dispatch({
        type: "setQueue",
        tracks: [song(1, { availability: "unavailable" }), song(2)],
        startIndex: 0,
      }),
    );
    expect(loads()).toEqual([id(2)]);
    expect(showSnackbar).toHaveBeenCalledTimes(1);
  });

  it("loads the song again when Next lands back on it while it resolves", async () => {
    const { player } = render({ skipDisliked: true });
    await run(() => void player().rate(video(2), "dislike"));
    await run(() => player().setRepeat("all"));
    youtube.resolve.mockImplementation(
      (videoId) => new Promise((resolve) => setTimeout(() => resolve(lease(videoId)), 1000)),
    );
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => player().next());
    expect(player().track?.id).toBe(id(1));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(loads()).toEqual([id(1)]);
    await playing();
    await emit({ type: "ended", trackId: id(1) });
    expect(loads()).toEqual([id(1), id(1)]);
  });

  it("goes on when the song playing is disliked here", async () => {
    const { player } = render();
    await run(() => player().playTrack(songs(1, 2), id(1)));
    await run(() => void player().rate(video(1), "dislike"));
    expect(youtube.rate).toHaveBeenCalledWith(video(1), "dislike");
    expect(player().track?.id).toBe(id(2));
  });

  it("goes on when YouTube says the song that came up is disliked", async () => {
    const { player } = render({ skipDisliked: true });
    await run(() => player().playTrack(songs(1, 2, 3), id(1)));
    youtube.shareQueue.mockResolvedValue("dislike");
    await run(() => player().next());
    await playing();
    expect(player().track?.id).toBe(id(3));
  });
});

describe("what the queue plays from", () => {
  it("adds a playlist's later pages and shares it as the queue's playlist", async () => {
    let page = (_tracks: readonly Track[], _loading: boolean) => {};
    const stop = vi.fn<() => void>();
    follow.mockImplementation((_, listener) => {
      page = listener;
      listener(songs(1, 2), true);
      return stop;
    });
    const { player } = render();
    await run(() =>
      player().playTrack(songs(1, 2), id(1), { kind: "playlist", id: "PL1", title: "Mine" }),
    );
    expect(player().playingFrom).toEqual({ title: "Mine", device: null });
    expect(player().filling).toBe(true);
    await run(() => page([...songs(1, 2, 3), song(4, { availability: "unavailable" })], false));
    expect(queueIds(player())).toEqual([id(1), id(2), id(3)]);
    expect(player().filling).toBe(false);
    expect(stop).toHaveBeenCalled();
    expect(player().savedSource()).toEqual({
      playlistId: "PL1",
      ids: [id(1), id(2), id(3), id(4)],
    });
    await playing();
    expect(youtube.shareQueue).toHaveBeenCalledWith(video(1), "PL1");
    expect(player().shared).toBeNull();
  });

  it("stops growing once another queue replaces it", async () => {
    let page = (_tracks: readonly Track[], _loading: boolean) => {};
    const stop = vi.fn<() => void>();
    follow.mockImplementation((_, listener) => {
      page = listener;
      return stop;
    });
    const { player } = render();
    await run(() =>
      player().playTrack(songs(1), id(1), { kind: "playlist", id: "PL1", title: "Mine" }),
    );
    await run(() => player().playTrack(songs(5), id(5), { kind: "list", title: "Album" }));
    expect(stop).toHaveBeenCalled();
    await run(() => page(songs(1, 2), false));
    expect(queueIds(player())).toEqual([id(5)]);
    expect(player().playingFrom).toEqual({ title: "Album", device: null });
    expect(player().savedSource()).toBeNull();
  });

  it("starts a song's radio", async () => {
    youtube.radio.mockResolvedValue(songs(2, 3));
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1), { kind: "radio" }));
    expect(youtube.radio).toHaveBeenCalledWith(video(1));
    expect(queueIds(player())).toEqual([id(1), id(2), id(3)]);
    expect(player().playingFrom).toMatchObject({ title: "Song 1 radio" });
    expect(player().filling).toBe(false);
  });

  it("tunes the radio it plays, and no other", async () => {
    const { player } = render();
    await run(() =>
      player().playTrack(songs(1, 2), id(1), { kind: "list", title: "Mix", radio: "RD1" }),
    );
    await run(() => player().tune("RD9", "RD2", songs(7)));
    expect(queueIds(player())).toEqual([id(1), id(2)]);
    await run(() => player().tune("RD1", "RD2", songs(8, 9)));
    expect(queueIds(player())).toEqual([id(1), id(8), id(9)]);
    expect(player().playingFrom).toMatchObject({ title: "Mix", radio: "RD1", tuned: "RD2" });
    await run(() => player().tune("RD1", "RD3", songs(6), { title: "Edited", thumbnails: [] }));
    expect(player().playingFrom).toEqual({ title: "Edited", device: null, radio: "RD3" });
  });

  it("remembers what it shared with the account", async () => {
    youtube.shareQueue.mockResolvedValue("none");
    const { player } = render();
    await run(() => player().playTrack(songs(1), id(1)));
    await playing();
    expect(player().shared).toEqual({ account: "me", videoId: video(1), playlistId: null });
    await emit({ type: "status", status: "paused" });
    await playing();
    expect(youtube.shareQueue).toHaveBeenCalledTimes(1);
  });
});

describe("shuffle play", () => {
  const from = { kind: "playlist", id: "PL1", title: "Mine" } as const;

  it("shuffles here by default", async () => {
    const { player } = render();
    let how: unknown;
    await run(
      () =>
        void player()
          .shufflePlay(songs(1, 2, 3))
          .then((start) => (how = start)),
    );
    expect(how).toBe("local");
    expect(player().queue.shuffle).toBe(true);
    expect(queueIds(player()).toSorted()).toEqual([id(1), id(2), id(3)]);
  });

  it("follows YouTube Music's order when chosen", async () => {
    youtube.shuffle.mockResolvedValue({ tracks: songs(3, 1), more: "next" });
    youtube.shuffleMore.mockResolvedValue({ tracks: songs(2), more: null });
    const { player } = render({ shuffleWith: "youtube" });
    let how: unknown;
    await run(
      () =>
        void player()
          .shufflePlay(songs(1, 2, 3), from)
          .then((s) => (how = s)),
    );
    expect(how).toBe("youtube");
    expect(player().queue.shuffle).toBe(false);
    expect(queueIds(player())).toEqual([id(3), id(1), id(2)]);
    expect(player().filling).toBe(false);
    expect(player().playingFrom).toEqual({ title: "Mine", device: null });
    expect(player().savedSource()).toEqual({ playlistId: "PL1", ids: [id(3), id(1), id(2)] });
  });

  it("falls back to shuffling here when YouTube Music's fails", async () => {
    youtube.shuffle.mockRejectedValue(new Error("offline"));
    const { player } = render({ shuffleWith: "youtube" });
    let how: unknown;
    await run(
      () =>
        void player()
          .shufflePlay(songs(1, 2), from)
          .then((s) => (how = s)),
    );
    expect(how).toBe("fallback");
    expect(player().queue.shuffle).toBe(true);
    expect(queueIds(player())).toHaveLength(2);
  });

  it("gives way to a queue started while it waited", async () => {
    let answer: (value: Awaited<ReturnType<YouTube["shuffle"]>>) => void = () => {};
    youtube.shuffle.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { player } = render({ shuffleWith: "youtube" });
    let how: unknown;
    await run(
      () =>
        void player()
          .shufflePlay(songs(1, 2), from)
          .then((s) => (how = s)),
    );
    await run(() => player().playTrack(songs(5), id(5)));
    await run(() => answer({ tracks: songs(2, 1), more: null }));
    expect(how).toBe("overtaken");
    expect(queueIds(player())).toEqual([id(5)]);
  });
});

describe("resuming", () => {
  it("cues another device's queue paused", async () => {
    const { player } = render();
    const queueFrom = { title: "Mine", device: "Phone" };
    await run(() => player().cue(songs(1, 2), 1, "PL1", queueFrom));
    expect(mpv.load.mock.calls[0]).toEqual([
      expect.objectContaining({ trackId: id(2) }),
      true,
      undefined,
      undefined,
    ]);
    expect(mpv.play).not.toHaveBeenCalled();
    expect(player().playingFrom).toEqual(queueFrom);
    expect(player().savedSource()).toEqual({ playlistId: "PL1", ids: [id(1), id(2)] });
    await run(() => player().play());
    expect(mpv.play).toHaveBeenCalledTimes(1);
  });

  it("puts back a saved queue, paused where it was", async () => {
    const shared = { account: "me", videoId: video(1), playlistId: "PL1" };
    const saved = {
      items: songs(1, 2),
      order: [0, 1],
      cursor: 0,
      repeat: "all",
      shuffle: false,
      source: { playlistId: "PL1", ids: [id(1), id(2)] },
      from: { title: "Mine", device: null },
      shared,
    } as unknown as SavedQueue;
    const { player } = render();
    let held: unknown;
    await run(() => (held = player().restore(saved, { trackId: id(1), positionMs: 42_000 })));
    expect(held).toBe(true);
    expect(mpv.load.mock.calls[0]?.slice(1)).toEqual([true, 42_000, undefined]);
    expect(player().shared).toEqual(shared);
    expect(player().playingFrom).toEqual({ title: "Mine", device: null });
    expect(player().savedSource()).toEqual({ playlistId: "PL1", ids: [id(1), id(2)] });
    // The retry after a refusal starts there too, until the song has played.
    await emit({ type: "error", trackId: id(1), message: "403" });
    expect(mpv.load.mock.calls[1]?.slice(1)).toEqual([true, 42_000, 2]);
    await playing();
    await run(() => player().retry());
    expect(mpv.load.mock.calls[2]?.[2]).toBeUndefined();
  });

  it("starts a restored song from the top when it is picked", async () => {
    const saved = {
      items: songs(1, 2),
      order: [0, 1],
      cursor: 0,
      repeat: "off",
      shuffle: false,
      source: null,
      from: null,
      shared: null,
    } as unknown as SavedQueue;
    const { player } = render();
    await run(() => player().restore(saved, { trackId: id(1), positionMs: 90_000 }));
    expect(mpv.load.mock.calls[0]?.slice(1, 3)).toEqual([true, 90_000]);
    await run(() => player().playTrack(songs(1, 2), id(1)));
    expect(mpv.load).toHaveBeenCalledTimes(2);
    expect(mpv.load.mock.calls[1]?.slice(1, 3)).toEqual([false, undefined]);
    expect(mpv.play).toHaveBeenCalledTimes(1);
  });

  it("starts another device's queue from the top, even on a song restored part way in", async () => {
    const saved = {
      items: songs(1),
      order: [0],
      cursor: 0,
      repeat: "off",
      shuffle: false,
      source: null,
      from: null,
      shared: null,
    } as unknown as SavedQueue;
    const { player } = render();
    await run(() => void player().restore(saved, { trackId: id(1), positionMs: 42_000 }));
    await run(() => player().dispatch({ type: "remove", trackId: id(1) }));
    await run(() => player().cue(songs(1), 0, null, null));
    expect(mpv.load.mock.calls.map(([, , startMs]) => startMs)).toEqual([42_000, undefined]);
  });

  it("refuses a saved queue that does not hold together", async () => {
    const { player } = render();
    let held: unknown;
    await run(() => {
      held = player().restore({ items: [], order: [], cursor: 3 } as unknown as SavedQueue, null);
    });
    expect(held).toBe(false);
    expect(loads()).toEqual([]);
  });
});

describe("autoplay", () => {
  it("suggests what follows the last song, once per song", async () => {
    youtube.radio.mockResolvedValue(songs(7, 8));
    const { player } = render({ autoplay: true });
    await run(() => player().playTrack(songs(1, 2), id(1)));
    expect(youtube.radio.mock.calls).toEqual([[video(2)]]);
    expect(player().queue.suggestions.map((t) => t.id)).toEqual([id(7), id(8)]);
  });

  it("waits for a playlist to arrive in full", async () => {
    let page = (_tracks: readonly Track[], _loading: boolean) => {};
    follow.mockImplementation((_, listener) => {
      page = listener;
      listener(songs(1), true);
      return () => {};
    });
    const { player } = render({ autoplay: true });
    await run(() =>
      player().playTrack(songs(1), id(1), { kind: "playlist", id: "PL1", title: "Mine" }),
    );
    expect(youtube.radio).not.toHaveBeenCalled();
    await run(() => page(songs(1, 2), false));
    expect(youtube.radio.mock.calls).toEqual([[video(2)]]);
  });

  it("drops its suggestions when turned off, and asks again when back on", async () => {
    youtube.radio.mockResolvedValue(songs(7));
    const { player, rerender, update } = render({ autoplay: true });
    await run(() => player().playTrack(songs(1), id(1)));
    await run(() => rerender({ settings: { autoplay: false }, account: "me" }));
    expect(player().queue.suggestions).toEqual([]);
    await run(() => rerender({ settings: { autoplay: true }, account: "me" }));
    expect(youtube.radio).toHaveBeenCalledTimes(2);
    act(() => player().setAutoplay(false));
    expect(update).toHaveBeenCalledWith({ autoplay: false });
  });
});
