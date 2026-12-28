// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Track, TrackId } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { useMixFeed } from "./useMixFeed.ts";

const engine = vi.hoisted(() => ({
  openMix: vi.fn<(typeof realEngine)["openMix"]>(),
  mixMore: vi.fn<(typeof realEngine)["mixMore"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

const BATCH = 25;
const songs = (from: number, count = BATCH) =>
  Array.from(
    { length: count },
    (_, i) => ({ id: `yt:${from + i}`, availability: "available" }) as unknown as Track,
  );
const batch = (n: number): Awaited<ReturnType<(typeof realEngine)["openMix"]>> => ({
  tracks: songs(n * BATCH),
  more: String(n + 1),
});

/** A queue on its first song, fed by `mix`. */
function play(start: Track[], mix: string | null = "RDmix") {
  return renderHook(
    (props: { mix: string | null; at: number }) => {
      const [queued, setQueued] = useState(start);
      const feed = useMixFeed({
        mix: props.mix,
        left: queued.length - props.at - 1,
        trackId: (queued[props.at]?.id ?? null) as TrackId | null,
        queued,
        onSongs: (tracks) => setQueued((all) => [...all, ...tracks]),
      });
      return { queued, ...feed };
    },
    { initialProps: { mix, at: 0 } },
  );
}

beforeEach(() => {
  engine.openMix.mockReset().mockResolvedValue(batch(0));
  engine.mixMore.mockReset().mockImplementation(async (handle) => batch(Number(handle)));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a queue playing a mix", () => {
  it("grows past the first batch, then waits until it runs low", async () => {
    const { result, rerender } = play(songs(0));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.queued.map((t) => t.id)).toEqual(songs(0, 125).map((t) => t.id));
    expect(engine.mixMore).toHaveBeenCalledTimes(4);

    rerender({ mix: "RDmix", at: 30 });
    await waitFor(() => expect(result.current.queued).toHaveLength(150));
    expect(engine.openMix).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing when no mix plays", async () => {
    const { result } = play(songs(0), null);
    await act(async () => {});
    expect(engine.openMix).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ feeding: false, loading: false });
  });

  it("starts the mix over when its place is lost", async () => {
    engine.mixMore.mockRejectedValueOnce(new Error("this mix page has expired"));
    const { result } = play(songs(0));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(engine.openMix).toHaveBeenCalledTimes(2);
    expect(result.current.queued).toHaveLength(125);
  });

  it("leaves the queue to autoplay after a failure, and tries again on the next song", async () => {
    engine.openMix.mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = play(songs(0));
    await waitFor(() => expect(result.current.feeding).toBe(false));
    expect(engine.openMix).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);

    rerender({ mix: "RDmix", at: 1 });
    await waitFor(() => expect(result.current.queued).toHaveLength(125));
  });

  it("stops asking a mix that only repeats itself", async () => {
    engine.mixMore.mockImplementation(async () => batch(0));
    const { result } = play(songs(0));
    await waitFor(() => expect(result.current.feeding).toBe(false));
    expect(engine.openMix.mock.calls.length + engine.mixMore.mock.calls.length).toBe(8);
  });

  it("gets past a long queue's own songs over several songs after losing its place", async () => {
    // 20 batches queued, more than one song's worth of asking covers.
    const { result, rerender } = play(songs(0, 20 * BATCH));
    for (const at of [450, 451, 452]) {
      rerender({ mix: "RDmix", at });
      await waitFor(() => expect(result.current.loading).toBe(false));
    }
    expect(engine.openMix).toHaveBeenCalledTimes(1);
    expect(result.current.queued.length).toBeGreaterThan(20 * BATCH);
  });

  it("carries on from the same batch after a failed request", async () => {
    const { result, rerender } = play(songs(0));
    await waitFor(() => expect(result.current.queued).toHaveLength(125));
    engine.mixMore.mockRejectedValueOnce(new Error("offline"));
    engine.openMix.mockRejectedValueOnce(new Error("offline"));
    rerender({ mix: "RDmix", at: 30 });
    await waitFor(() => expect(result.current.feeding).toBe(false));

    engine.mixMore.mockClear();
    rerender({ mix: "RDmix", at: 31 });
    await waitFor(() => expect(result.current.queued).toHaveLength(150));
    expect(engine.mixMore.mock.calls[0]).toEqual(["5"]);
  });

  it("drops a batch of a mix that was swapped for a chip's", async () => {
    let arrive: (value: ReturnType<typeof batch>) => void = () => {};
    engine.openMix.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    const { result, rerender } = play(songs(0));
    engine.openMix.mockResolvedValue({ tracks: songs(1000, 110), more: null });
    rerender({ mix: "RDchip", at: 0 });
    await waitFor(() => expect(result.current.queued).toHaveLength(135));
    await act(async () => arrive({ tracks: songs(500), more: null }));
    expect(result.current.queued).toHaveLength(135);
  });
});
