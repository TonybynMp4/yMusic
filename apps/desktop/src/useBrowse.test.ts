import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import type { AlbumPage, PlaylistPage, Track } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";

type Engine = typeof realEngine;

const engine = vi.hoisted(() => ({
  album: vi.fn<Engine["album"]>(),
  playlist: vi.fn<Engine["playlist"]>(),
  playlistMore: vi.fn<Engine["playlistMore"]>(),
}));

// The real engine starts a worker; these tests only need what it returns.
vi.mock("./engine.ts", () => ({ engine }));

/** The cache is a module-level client, so each test gets a fresh copy. */
let browse: typeof import("./useBrowse.ts");
let queryClient: typeof import("./query.ts").queryClient;

const album = (id: string) => ({ kind: "album", id }) as const;
const playlistPage = { title: "Mix", tracks: [], itemIds: [] } as unknown as PlaylistPage;

/** Opens an album and waits for it, leaving nothing following it. */
async function visit(id: string): Promise<void> {
  await browse.settledPage(album(id));
}

function albumFetches(id: string): number {
  return engine.album.mock.calls.filter(([asked]) => asked === id).length;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.resetModules();
  engine.album.mockReset().mockImplementation(async (id) => ({ title: id }) as AlbumPage);
  engine.playlist.mockReset().mockResolvedValue({ page: playlistPage, more: null });
  engine.playlistMore.mockReset();
  browse = await import("./useBrowse.ts");
  ({ queryClient } = await import("./query.ts"));
});

describe("the browse page cache", () => {
  it("keeps the 10 most recent pages and fetches an older one again", async () => {
    for (let i = 0; i <= 10; i++) await visit(`a${i}`);
    expect(engine.album).toHaveBeenCalledTimes(11);

    for (let i = 1; i <= 10; i++) await visit(`a${i}`);
    expect(engine.album).toHaveBeenCalledTimes(11);

    await visit("a0");
    expect(albumFetches("a0")).toBe(2);
  });

  it("moves a page opened again to the back of the line", async () => {
    for (let i = 0; i < 10; i++) await visit(`a${i}`);
    await visit("a0");
    await visit("a10");

    await visit("a0");
    expect(albumFetches("a0")).toBe(1);
    await visit("a1");
    expect(albumFetches("a1")).toBe(2);
  });

  it("forgets every page when the account changes, one on screen included", async () => {
    await visit("a0");
    engine.playlist.mockResolvedValue({
      page: { ...playlistPage, tracks: [{ id: "yt:1" }] } as unknown as PlaylistPage,
      more: "next",
    });
    const mix = { kind: "playlist", id: "RDmix" } as const;
    const observer = new QueryObserver(queryClient, {
      queryKey: ["browse", "playlist", "RDmix"],
      queryFn: () => engine.playlist("RDmix"),
    });
    const stop = observer.subscribe(() => {});
    await browse.settledPage(mix);
    expect(engine.playlist).toHaveBeenCalledTimes(1);

    browse.resetBrowseCache();
    expect(browse.browseState(mix).status).toBe("loading");
    await browse.settledPage(mix);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
    expect(engine.playlistMore).not.toHaveBeenCalled();
    stop();

    await visit("a0");
    expect(albumFetches("a0")).toBe(2);
  });

  it("never drops a page something follows, and drops it once nothing does", async () => {
    const stop = browse.followPlaylist("p", () => {});
    await flush();
    for (let i = 0; i < 10; i++) await visit(`a${i}`);

    // Eleven pages: the followed playlist is the oldest, so a0 went instead.
    await visit("a1");
    expect(albumFetches("a1")).toBe(1);
    await visit("a0");
    expect(albumFetches("a0")).toBe(2);

    stop();
    await visit("a10");
    browse.followPlaylist("p", () => {})();
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("never drops a page still loading", async () => {
    let arrive: (first: Awaited<ReturnType<Engine["playlist"]>>) => void = () => {};
    engine.playlist.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    browse.followPlaylist("slow", () => {})();
    for (let i = 0; i < 10; i++) await visit(`a${i}`);

    arrive({ page: playlistPage, more: null });
    await browse.settledPage({ kind: "playlist", id: "slow" });
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("never drops a playlist still loading more rows", async () => {
    let rest: (more: Awaited<ReturnType<Engine["playlistMore"]>>) => void = () => {};
    engine.playlist.mockResolvedValueOnce({ page: playlistPage, more: "next" });
    engine.playlistMore.mockImplementationOnce(() => new Promise((resolve) => (rest = resolve)));
    browse.followPlaylist("long", () => {})();
    await flush();
    for (let i = 0; i < 10; i++) await visit(`a${i}`);

    let loading = true;
    const stop = browse.followPlaylist("long", (_, more) => (loading = more));
    expect(engine.playlist).toHaveBeenCalledTimes(1);
    expect(loading).toBe(true);

    rest({ tracks: [], itemIds: [], more: null });
    await flush();
    expect(loading).toBe(false);
    stop();
  });
});

describe("a page in the cache", () => {
  it("fetches a page that failed again the next time it is asked for", async () => {
    engine.album.mockRejectedValueOnce(new Error("offline"));
    await expect(browse.settledPage(album("a"))).rejects.toThrow("offline");
    await expect(browse.settledPage(album("a"))).resolves.toMatchObject({ page: { title: "a" } });
    expect(albumFetches("a")).toBe(2);
  });

  it("keeps showing a page being refreshed until the new copy arrives", async () => {
    await visit("a");
    let arrive: (page: AlbumPage) => void = () => {};
    engine.album.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    const route = album("a");
    browse.refreshPage(route);
    // Nothing shows it, so it is only marked stale and fetched on the next look.
    expect(albumFetches("a")).toBe(1);
    const next = browse.settledPage(route);
    expect(browse.browseState(route)).toMatchObject({
      status: "ready",
      page: { page: { title: "a" } },
    });
    arrive({ title: "renamed" } as AlbumPage);
    await expect(next).resolves.toMatchObject({ page: { title: "renamed" } });
    expect(albumFetches("a")).toBe(2);
  });

  it("shows a copy from an earlier run at once and fetches it again", async () => {
    // What a persister would restore: a page last updated before this run.
    queryClient.setQueryData(
      ["browse", "album", "old"],
      { page: { kind: "album", page: { title: "stale" } }, more: null },
      { updatedAt: 0 },
    );
    expect(browse.browseState(album("old"))).toMatchObject({ page: { page: { title: "stale" } } });
    await expect(browse.settledPage(album("old"))).resolves.toMatchObject({
      page: { title: "old" },
    });
    expect(albumFetches("old")).toBe(1);
  });
});

const PAGE = 100;

function tracks(from: number, count: number): Track[] {
  return Array.from({ length: count }, (_, i) => ({ id: `yt:${from + i}` }) as unknown as Track);
}

function ids(from: number, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `item:${from + i}`);
}

function first(id: string, more: string | null) {
  return {
    page: {
      id,
      title: "Liked Music",
      tracks: tracks(0, PAGE),
      itemIds: ids(0, PAGE),
    } as unknown as PlaylistPage,
    more,
  };
}

/** Continuations named by page number, each taking `ms` to arrive. */
function continuations(pages: number, ms: number) {
  return async (handle: string) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    const n = Number(handle);
    return {
      tracks: tracks(n * PAGE, PAGE),
      itemIds: ids(n * PAGE, PAGE),
      more: n + 1 < pages ? String(n + 1) : null,
    };
  };
}

/** Every update a queue following the playlist would get. */
function follow(id: string) {
  const seen: { count: number; loading: boolean }[] = [];
  const stop = browse.followPlaylist(id, (list, loading) =>
    seen.push({ count: list.length, loading }),
  );
  return { seen, stop };
}

describe("a long playlist", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows its rows a few times as they arrive, not once per page", async () => {
    engine.playlist.mockResolvedValue(first("PL1", "1"));
    engine.playlistMore.mockImplementation(continuations(19, 50));
    const { seen } = follow("PL1");
    await vi.runAllTimersAsync();

    expect(engine.playlistMore).toHaveBeenCalledTimes(18);
    // The first page at once, then at most one showing per 250 ms over the
    // 900 ms the rest takes, then the end.
    expect(seen[0]).toEqual({ count: PAGE, loading: true });
    expect(seen.length).toBeLessThanOrEqual(6);
    expect(seen.at(-1)).toEqual({ count: 1900, loading: false });
    expect(seen.slice(0, -1).every((update) => update.loading)).toBe(true);
    const counts = seen.map((update) => update.count);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it("keeps each row's id, and an edit made while it loads", async () => {
    engine.playlist.mockResolvedValue(first("PL5", "1"));
    engine.playlistMore.mockImplementation(continuations(3, 50));
    const route = { kind: "playlist", id: "PL5" } as const;
    browse.browseState(route);
    await vi.advanceTimersByTimeAsync(0);
    browse.patchPage(route, (p) =>
      p.kind === "playlist" ? { ...p, page: { ...p.page, title: "Renamed" } } : p,
    );
    await vi.runAllTimersAsync();

    const done = browse.browseState(route);
    if (done.status !== "ready" || done.page.kind !== "playlist") throw new Error("not ready");
    expect(done.page.page.title).toBe("Renamed");
    expect(done.page.page.itemIds).toEqual(ids(0, 3 * PAGE));
  });

  it("tries the first page again before failing", async () => {
    engine.playlist
      .mockRejectedValueOnce(new Error("timed out"))
      .mockResolvedValueOnce(first("PL2", null));
    const { seen } = follow("PL2");
    await vi.runAllTimersAsync();

    expect(engine.playlist).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([{ count: PAGE, loading: false }]);
  });

  it("fails after the first page fails twice", async () => {
    engine.playlist.mockRejectedValue(new Error("timed out"));
    follow("PL3");
    await vi.runAllTimersAsync();

    expect(engine.playlist).toHaveBeenCalledTimes(2);
    expect(browse.browseState({ kind: "playlist", id: "PL3" })).toEqual({
      status: "error",
      error: "timed out",
    });
  });

  it("keeps the rows when a page fails, and resumes from that page", async () => {
    const more = continuations(5, 10);
    engine.playlist.mockResolvedValue(first("PL4", "1"));
    engine.playlistMore
      .mockImplementationOnce(more)
      .mockImplementationOnce(more)
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementation(more);
    const route = { kind: "playlist", id: "PL4" } as const;
    browse.browseState(route);
    await vi.runAllTimersAsync();

    const failed = browse.browseState(route);
    if (failed.status !== "ready" || failed.page.kind !== "playlist") throw new Error("not ready");
    expect(failed.page.page.tracks).toHaveLength(300);
    expect(failed.loadingMore).toBe(false);
    expect(failed.resume).toBeTypeOf("function");

    failed.resume!();
    expect(browse.browseState(route)).toMatchObject({ loadingMore: true });
    expect(browse.browseState(route)).not.toHaveProperty("resume");
    await vi.runAllTimersAsync();

    expect(engine.playlistMore.mock.calls.map(([handle]) => handle)).toEqual([
      "1",
      "2",
      "3",
      "3",
      "4",
    ]);
    const done = browse.browseState(route);
    if (done.status !== "ready" || done.page.kind !== "playlist") throw new Error("not ready");
    expect(done.page.page.tracks).toHaveLength(500);
    expect(done.loadingMore).toBe(false);
    expect(done).not.toHaveProperty("resume");
  });

  it("reloads when the failed page has expired, keeping the rows on screen", async () => {
    const more = continuations(4, 10);
    engine.playlist.mockResolvedValue(first("PL5", "1"));
    engine.playlistMore
      .mockImplementationOnce(more)
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValueOnce(new Error("this playlist page has expired; reopen the playlist"))
      .mockImplementation(more);
    const { seen } = follow("PL5");
    await vi.runAllTimersAsync();

    const failed = browse.browseState({ kind: "playlist", id: "PL5" });
    if (failed.status !== "ready") throw new Error("not ready");
    expect(seen.at(-1)).toEqual({ count: 200, loading: false });

    failed.resume!();
    await vi.runAllTimersAsync();

    expect(engine.playlist).toHaveBeenCalledTimes(2);
    // Never back to the reloaded first page alone.
    expect(seen.map((update) => update.count)).toEqual([100, 200, 200, 400]);
    expect(seen.at(-1)).toEqual({ count: 400, loading: false });
  });

  it("keeps the rows on screen when the reload fails before catching up", async () => {
    const more = continuations(4, 10);
    engine.playlist.mockResolvedValue(first("PL6", "1"));
    engine.playlistMore
      .mockImplementationOnce(more)
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValueOnce(new Error("this playlist page has expired; reopen the playlist"))
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementation(more);
    const route = { kind: "playlist", id: "PL6" } as const;
    const { seen } = follow("PL6");
    await vi.runAllTimersAsync();
    const expired = browse.browseState(route);
    if (expired.status !== "ready") throw new Error("not ready");
    expired.resume!();
    await vi.runAllTimersAsync();

    // The reload got its first page, then failed: still the 200 rows, with Retry.
    const failed = browse.browseState(route);
    if (failed.status !== "ready" || failed.page.kind !== "playlist") throw new Error("not ready");
    expect(failed.page.page.tracks).toHaveLength(200);
    expect(failed.resume).toBeTypeOf("function");

    failed.resume!();
    await vi.runAllTimersAsync();

    expect(engine.playlist).toHaveBeenCalledTimes(2);
    // Never back to the reloaded first page alone.
    expect(seen.slice(1).every((update) => update.count >= 200)).toBe(true);
    expect(seen.at(-1)).toEqual({ count: 400, loading: false });
  });

  it("keeps a whole copy on screen when its refresh fails before catching up", async () => {
    const more = continuations(3, 10);
    engine.playlist.mockResolvedValue(first("PL11", "1"));
    engine.playlistMore
      .mockImplementationOnce(more)
      .mockImplementationOnce(more)
      .mockRejectedValueOnce(new Error("network"))
      .mockImplementation(more);
    const route = { kind: "playlist", id: "PL11" } as const;
    const { seen, stop } = follow("PL11");
    await vi.runAllTimersAsync();
    browse.refreshPage(route);
    await vi.runAllTimersAsync();

    const failed = browse.browseState(route);
    if (failed.status !== "ready" || failed.page.kind !== "playlist") throw new Error("not ready");
    expect(failed.page.page.tracks).toHaveLength(300);
    expect(failed.loadingMore).toBe(false);

    // Retry reloads it, still never showing fewer rows.
    failed.resume!();
    await vi.runAllTimersAsync();
    expect(engine.playlist).toHaveBeenCalledTimes(3);
    expect(seen.slice(1).every((update) => update.count === 300)).toBe(true);
    expect(browse.browseState(route)).not.toHaveProperty("resume");
    stop();
  });
});

describe("an endless mix", () => {
  const route = { kind: "playlist", id: "RDTMAK5uy_mix" } as const;

  /** Opens the mix's page, keeping how it stands after each change. */
  async function open() {
    engine.playlist.mockResolvedValue(first(route.id, "1"));
    engine.playlistMore.mockImplementation(continuations(Infinity, 0));
    const seen = { count: 0, more: null as (() => void) | null };
    browse.followPlaylist(route.id, (list) => {
      seen.count = list.length;
      const state = browse.browseState(route);
      seen.more = (state.status === "ready" && state.loadMore) || null;
    });
    await vi.waitFor(() => expect(seen.more).not.toBeNull());
    return seen;
  }

  it("loads one page, then another each time it is asked", async () => {
    const seen = await open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.count).toBe(PAGE);
    expect(engine.playlistMore).not.toHaveBeenCalled();

    seen.more!();
    await vi.waitFor(() => expect(seen.count).toBe(2 * PAGE));
    await vi.waitFor(() => expect(seen.more).not.toBeNull());
    seen.more!();
    await vi.waitFor(() => expect(seen.count).toBe(3 * PAGE));
    expect(engine.playlistMore.mock.calls.map(([handle]) => handle)).toEqual(["1", "2"]);
  });

  it("is settled after its first page, so its menu does not wait for an end", async () => {
    await open();
    const page = await browse.settledPage(route);
    expect(page.kind === "playlist" && page.page.tracks).toHaveLength(PAGE);
  });

  it("keeps its songs when a page fails, and Retry asks for that page again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const seen = await open();
    engine.playlistMore.mockRejectedValueOnce(new Error("network"));
    seen.more!();
    await vi.waitFor(() => expect(browse.browseState(route)).toHaveProperty("resume"));
    expect(seen).toEqual({ count: PAGE, more: null });

    const failed = browse.browseState(route);
    if (failed.status !== "ready") throw new Error("not ready");
    failed.resume!();
    await vi.waitFor(() => expect(seen.count).toBe(2 * PAGE));
    expect(engine.playlistMore.mock.calls.map(([handle]) => handle)).toEqual(["1", "1"]);
    vi.restoreAllMocks();
  });

  it("starts over when its page has expired, without the songs already shown", async () => {
    const seen = await open();
    engine.playlistMore.mockRejectedValueOnce(new Error("this playlist page has expired"));
    const again = first(route.id, "7");
    again.page.tracks = tracks(PAGE - 10, PAGE);
    engine.playlist.mockResolvedValueOnce(again);
    seen.more!();
    await vi.waitFor(() => expect(seen.count).toBe(2 * PAGE - 10));
    seen.more!();
    await vi.waitFor(() => expect(engine.playlistMore).toHaveBeenLastCalledWith("7"));
  });

  it("goes back to one page on Refresh", async () => {
    const seen = await open();
    seen.more!();
    await vi.waitFor(() => expect(seen.count).toBe(2 * PAGE));
    browse.refreshPage(route);
    await vi.waitFor(() => expect(seen.count).toBe(PAGE));
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("still loads YouTube's curated playlists whole", async () => {
    engine.playlist.mockResolvedValue(first("RDCLAK5uy_x", "1"));
    engine.playlistMore.mockImplementation(continuations(3, 0));
    const page = await browse.settledPage({ kind: "playlist", id: "RDCLAK5uy_x" });
    expect(page.kind === "playlist" && page.page.tracks).toHaveLength(3 * PAGE);
  });
});

describe("a playlist changed from outside its page", () => {
  it("is fetched again on the next visit", async () => {
    const route = { kind: "playlist", id: "PL7" } as const;
    await browse.settledPage(route);
    browse.playlistChanged("PL7");
    await browse.settledPage(route);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("is fetched again when opened by its browse id", async () => {
    const route = { kind: "playlist", id: "VLPL8" } as const;
    await browse.settledPage(route);
    browse.playlistChanged("PL8");
    await browse.settledPage(route);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("is fetched again at once while something shows it", async () => {
    const stop = browse.followPlaylist("PL10", () => {});
    await flush();
    browse.playlistChanged("PL10");
    await flush();
    expect(engine.playlist).toHaveBeenCalledTimes(2);
    stop();
  });

  it("leaves a playlist never opened uncached", () => {
    browse.playlistChanged("PL9");
    expect(engine.playlist).not.toHaveBeenCalled();
  });
});
