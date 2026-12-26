// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { PlaybackStatus, Track, TrackId } from "@ymusic/core";

import { createPositionStore } from "./usePlayback.ts";

const engine = vi.hoisted(() => ({
  played: vi.fn<(videoId: string, playlistId: string | null) => Promise<string | null>>(
    async () => "play-1",
  ),
  watched: vi.fn<() => Promise<void>>(async () => undefined),
}));
const historyRecord = vi.hoisted(() =>
  vi.fn<(track: Track, startedAt: number, listenedMs: number) => Promise<void>>(
    async () => undefined,
  ),
);

// The real engine starts a worker; these tests only need what it is asked.
vi.mock("./engine.ts", () => ({ engine }));
vi.mock("@ymusic/ipc", () => ({ historyRecord }));

const { useListenLog } = await import("./useListenLog.ts");
const { useWatchHistory } = await import("./useWatchHistory.ts");

function song(id: string): Track {
  return {
    id: id as TrackId,
    title: id,
    artists: [{ name: "Band", channelId: null }],
    album: null,
    albumId: null,
    durationMs: 200_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

/** Plays from the current position to `to`, a second at a time. */
function playTo(position: ReturnType<typeof createPositionStore>, to: number): void {
  for (let ms = position.get() + 1000; ms <= to; ms += 1000) position.set(ms);
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useListenLog", () => {
  interface Props {
    track: Track | null;
    status: PlaybackStatus;
    durationMs?: number | null;
    /** The song mpv has. The queue's track when left out. */
    heardId?: TrackId | null;
    picks?: number;
  }

  function render(enabled = true) {
    const position = createPositionStore();
    const initialProps: Props = {
      track: song("local:a"),
      status: "loading",
    };
    const view = renderHook(
      ({ track, status, durationMs = null, heardId = track?.id ?? null, picks }: Props) =>
        useListenLog(track, heardId, status, durationMs, position, enabled, picks),
      { initialProps },
    );
    return { position, ...view };
  }

  it("records a local file with the time heard when the next song starts", () => {
    const { position, rerender } = render();
    rerender({ track: song("local:a"), status: "playing" });
    playTo(position, 60_000);
    expect(historyRecord).not.toHaveBeenCalled();

    rerender({ track: song("yt:b"), status: "loading" });
    expect(historyRecord).toHaveBeenCalledTimes(1);
    const [track, , listenedMs] = historyRecord.mock.calls[0]!;
    expect(track.id).toBe("local:a");
    expect(listenedMs).toBe(59_000);
  });

  it("does not count a seek as time heard", () => {
    const { position, rerender } = render();
    rerender({ track: song("yt:a"), status: "playing" });
    playTo(position, 10_000);
    position.set(150_000);
    playTo(position, 155_000);
    rerender({ track: null, status: "ended" });
    const [, , listenedMs] = historyRecord.mock.calls[0]!;
    expect(listenedMs).toBe(14_000);
  });

  it("saves a play as it goes, so a sudden quit keeps it", () => {
    vi.useFakeTimers();
    const { position, rerender } = render();
    rerender({ track: song("local:a"), status: "playing" });
    for (let ms = 1000; ms <= 25_000; ms += 1000) {
      vi.advanceTimersByTime(1000);
      position.set(ms);
    }
    expect(historyRecord.mock.calls.map(([, , heard]) => heard)).toEqual([9000, 19_000]);

    // A pause saves at once, and the play carries on from there.
    rerender({ track: song("local:a"), status: "paused" });
    expect(historyRecord.mock.calls[2]![2]).toBe(24_000);
    const starts = new Set(historyRecord.mock.calls.map(([, startedAt]) => startedAt));
    expect(starts.size).toBe(1);
  });

  it("takes the length from the player when the song came without one", () => {
    const { position, rerender } = render();
    const track = { ...song("yt:a"), durationMs: null };
    rerender({ track, status: "playing" });
    rerender({ track, status: "playing", durationMs: 232_000 });
    playTo(position, 40_000);
    rerender({ track: song("yt:b"), status: "loading" });
    expect(historyRecord.mock.calls[0]![0].durationMs).toBe(232_000);
  });

  it("gives the song still playing what is heard while the next one resolves", () => {
    const { position, rerender } = render();
    const a = song("yt:a");
    rerender({ track: a, status: "playing", durationMs: 200_000 });
    playTo(position, 20_000);

    // The queue is on the next song, but mpv still plays the first, with its
    // status, position and length.
    const b = { ...song("yt:b"), durationMs: null };
    rerender({ track: b, heardId: a.id, status: "playing", durationMs: 200_000 });
    playTo(position, 25_000);
    expect(historyRecord).not.toHaveBeenCalled();

    rerender({ track: b, status: "loading" });
    expect(historyRecord).toHaveBeenCalledTimes(1);
    expect(historyRecord.mock.calls[0]![0].id).toBe("yt:a");
    expect(historyRecord.mock.calls[0]![2]).toBe(24_000);

    // The next song starts once mpv has it, with its own length.
    position.set(0);
    rerender({ track: b, status: "playing", durationMs: 180_000 });
    playTo(position, 10_000);
    rerender({ track: null, status: "ended" });
    expect(historyRecord).toHaveBeenCalledTimes(2);
    const [next, , heard] = historyRecord.mock.calls[1]!;
    expect(next.id).toBe("yt:b");
    expect(next.durationMs).toBe(180_000);
    expect(heard).toBe(9000);
  });

  it("starts a new play when the song you hear is picked again", () => {
    vi.useFakeTimers();
    const { position, rerender } = render();
    const a = song("yt:a");
    rerender({ track: a, status: "playing", picks: 1 });
    playTo(position, 20_000);
    vi.advanceTimersByTime(5000);

    // Picking another song leaves the play going while mpv still plays this one.
    const b = song("yt:b");
    rerender({ track: b, heardId: a.id, status: "playing", picks: 2 });
    expect(historyRecord).not.toHaveBeenCalled();

    rerender({ track: a, status: "playing", picks: 3 });
    expect(historyRecord.mock.calls.map(([, , heard]) => heard)).toEqual([19_000]);
    position.set(0);
    playTo(position, 10_000);
    rerender({ track: null, status: "ended", picks: 3 });
    const starts = new Set(historyRecord.mock.calls.map(([, startedAt]) => startedAt));
    expect(starts.size).toBe(2);
    expect(historyRecord.mock.lastCall![2]).toBe(10_000);
  });

  it("records nothing while turned off", () => {
    const { position, rerender } = render(false);
    rerender({ track: song("yt:a"), status: "playing" });
    playTo(position, 60_000);
    rerender({ track: null, status: "ended" });
    expect(historyRecord).not.toHaveBeenCalled();
  });
});

describe("useWatchHistory", () => {
  function render(trackId: TrackId) {
    const position = createPositionStore();
    return renderHook(
      ({ status }: { status: PlaybackStatus }) =>
        useWatchHistory(trackId, status, position, false, () => null),
      { initialProps: { status: "loading" as PlaybackStatus } },
    );
  }

  it("reports a YouTube song by its queue id, whatever it streams from", () => {
    // The hook never sees the lease, so a YouTube song played from a local
    // copy still goes to the account as that YouTube song.
    const { rerender } = render("yt:abc" as TrackId);
    rerender({ status: "playing" });
    expect(engine.played).toHaveBeenCalledWith("abc", null);
  });

  it("does not report a local file", () => {
    const { rerender } = render("local:a" as TrackId);
    rerender({ status: "playing" });
    expect(engine.played).not.toHaveBeenCalled();
  });
});
