// @vitest-environment jsdom
import { QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ clearPlaybackCache: vi.fn<() => Promise<void>>() }));
const ipc = vi.hoisted(() => ({
  cacheClear: vi.fn<() => Promise<void>>(),
  cacheInfo: vi.fn<() => Promise<unknown>>(),
}));

// The real engine starts a worker, and the real commands need Tauri.
vi.mock("./engine.ts", () => ({ engine }));
vi.mock("@ymusic/ipc", async (original) => ({ ...(await original<object>()), ...ipc }));

const { clearCache, clearEveryCache, idlePageCount, streamCount } = await import("./caches.ts");
const { queryClient } = await import("./query.ts");

const PAGE = ["browse", "album", "a"];
const YEAR = ["song-year", "v"];
const STREAM = ["stream", "high", "yt:v"];
const SCRIPT = "ymusic.player-script";

const has = (key: string[]) => queryClient.getQueryData(key) !== undefined;

beforeEach(() => {
  queryClient.clear();
  engine.clearPlaybackCache.mockReset().mockResolvedValue();
  ipc.cacheClear.mockReset().mockResolvedValue();
  for (const key of [PAGE, YEAR, STREAM]) queryClient.setQueryData(key, {});
  localStorage.setItem(SCRIPT, "{}");
  localStorage.setItem("other", "kept");
});

describe("clearCache", () => {
  it("empties only the artwork", async () => {
    await clearCache("artwork");
    expect(ipc.cacheClear).toHaveBeenCalledTimes(1);
    expect([PAGE, YEAR, STREAM].every(has)).toBe(true);
    expect(localStorage.getItem(SCRIPT)).toBe("{}");
  });

  it("forgets pages and song years but not streams", async () => {
    await clearCache("pages");
    expect(has(PAGE)).toBe(false);
    expect(has(YEAR)).toBe(false);
    expect(has(STREAM)).toBe(true);
    expect(ipc.cacheClear).not.toHaveBeenCalled();
  });

  it("keeps a page something follows, and fetches a list on screen again", async () => {
    const page = new QueryObserver(queryClient, { queryKey: PAGE, staleTime: Infinity });
    const lists = vi.fn<() => Promise<string>>().mockResolvedValue("new");
    const saved = ["saved", "me", "albums", ""];
    queryClient.setQueryData(saved, "old");
    const list = new QueryObserver(queryClient, {
      queryKey: saved,
      queryFn: lists,
      staleTime: Infinity,
    });
    const stops = [page.subscribe(() => {}), list.subscribe(() => {})];
    await clearCache("pages");
    expect(has(PAGE)).toBe(true);
    expect(queryClient.getQueryData(saved)).toBe("old");
    await vi.waitFor(() => expect(queryClient.getQueryData(saved)).toBe("new"));
    expect(lists).toHaveBeenCalledTimes(1);
    for (const stop of stops) stop();
  });

  it("lets a page still loading finish for whoever waits for it", async () => {
    let finish = (_page: string) => {};
    const waiting = queryClient.fetchQuery({
      queryKey: ["browse", "playlist", "p"],
      queryFn: () => new Promise<string>((resolve) => (finish = resolve)),
    });
    await clearCache("pages");
    finish("songs");
    await expect(waiting).resolves.toBe("songs");
  });

  it("forgets streams and the player script, here and in the engine", async () => {
    await clearCache("playback");
    expect(has(STREAM)).toBe(false);
    expect(has(PAGE)).toBe(true);
    expect(localStorage.getItem(SCRIPT)).toBeNull();
    expect(localStorage.getItem("other")).toBe("kept");
    expect(engine.clearPlaybackCache).toHaveBeenCalledTimes(1);
  });
});

describe("clearEveryCache", () => {
  it("leaves local covers alone and empties the rest when one cache fails", async () => {
    ipc.cacheClear.mockRejectedValue(new Error("read-only"));
    await expect(clearEveryCache()).rejects.toThrow("read-only");
    expect(ipc.cacheClear).toHaveBeenCalledTimes(1);
    expect([PAGE, YEAR, STREAM].some(has)).toBe(false);
    expect(engine.clearPlaybackCache).toHaveBeenCalledTimes(1);
  });
});

describe("the counts", () => {
  it("count what clearing would drop, and are zero after it", async () => {
    void queryClient.prefetchQuery({
      queryKey: ["browse", "album", "loading"],
      queryFn: () => new Promise(() => {}),
    });
    queryClient.setQueryData(["search", true, "abba", null], {});
    await queryClient.prefetchQuery({
      queryKey: ["disk-use"],
      queryFn: () => ({}),
      meta: { page: false },
    });
    expect(idlePageCount()).toBe(3);
    expect(streamCount()).toBe(1);
    await clearEveryCache();
    expect(idlePageCount()).toBe(0);
    expect(streamCount()).toBe(0);
  });

  it("leave out a page on screen, which clearing keeps", () => {
    const page = new QueryObserver(queryClient, { queryKey: PAGE, staleTime: Infinity });
    const stop = page.subscribe(() => {});
    expect(idlePageCount()).toBe(1);
    stop();
    expect(idlePageCount()).toBe(2);
  });
});
