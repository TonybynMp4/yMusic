// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { PlaybackStatus, Track, TrackId } from "@ymusic/core";

import type { PositionStore } from "./usePlayback.ts";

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

function positions(): PositionStore & { set(ms: number): void } {
  let position = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => position,
    set(ms) {
      position = ms;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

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
function playTo(position: ReturnType<typeof positions>, to: number): void {
  for (let ms = position.get() + 1000; ms <= to; ms += 1000) position.set(ms);
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useListenLog", () => {
  function render(enabled = true) {
    const position = positions();
    const initialProps: { track: Track | null; status: PlaybackStatus } = {
      track: song("local:a"),
      status: "loading",
    };
    const view = renderHook(
      ({ track, status }: { track: Track | null; status: PlaybackStatus }) =>
        useListenLog(track, status, position, enabled),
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
    const position = positions();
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
