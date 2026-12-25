import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AlbumPage, PlaylistPage, Track } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";

type Engine = typeof realEngine;

const engine = vi.hoisted(() => ({
  album: vi.fn<Engine["album"]>(),
  playlist: vi.fn<Engine["playlist"]>(),
  playlistMore: vi.fn<Engine["playlistMore"]>(),
  releasePlaylistMore: vi.fn<Engine["releasePlaylistMore"]>(),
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
  engine.releasePlaylistMore.mockReset();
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

/** A playlist's page as it shows now, and whether more is coming. */
function shownPlaylist(id: string) {
  const state = browse.browseState({ kind: "playlist", id });
  if (state.status !== "ready" || state.page.kind !== "playlist") throw new Error("not open");
  return { ...state.page.page, loadingMore: state.loadingMore, resume: state.resume };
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

describe("a playlist changed from outside its page", () => {
  it("is fetched again on the next visit", async () => {
    const route = { kind: "playlist", id: "PL7" } as const;
    await browse.settledPage(route);
    browse.playlistChanged("PL7");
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

describe("songs saved to a playlist from outside its page", () => {
  const route = { kind: "playlist", id: "PL20" } as const;
  const track = (id: string) => ({ id: `yt:${id.padEnd(11, "_")}` }) as Track;
  const rowIds = (...names: string[]) => names.map((name) => track(name).id);
  const video = (id: string) => id.padEnd(11, "_");
  /** An answer from a playlist that held two songs before. */
  const saved = (opensOn: string | null, ...names: string[]) => ({
    count: 2 + names.length,
    items: names.map((name) => ({ videoId: video(name), itemId: `new-${name}` })),
    first: opensOn === null ? null : video(opensOn),
    thumbnails: [{ url: "https://i/new", width: 60, height: 60 }],
  });
  const opened = {
    title: "Mix",
    tracks: [track("a"), track("b")],
    itemIds: ["S1", "S2"],
    trackCount: 2,
    thumbnails: [],
  } as unknown as PlaylistPage;

  const shown = () => shownPlaylist("PL20");

  beforeEach(async () => {
    engine.playlist.mockResolvedValue({ page: opened, more: null });
    await browse.settledPage(route);
  });

  it("go to the end without a fetch when it opens on the same song", async () => {
    browse.playlistGained("PL20", [track("c"), track("d")], saved("a", "c", "d"));
    await browse.settledPage(route);
    expect(shown().tracks.map((t) => t.id)).toEqual(rowIds("a", "b", "c", "d"));
    expect(shown().itemIds).toEqual(["S1", "S2", "new-c", "new-d"]);
    expect(shown().trackCount).toBe(4);
    expect(shown().thumbnails).toEqual([{ url: "https://i/new", width: 60, height: 60 }]);
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("go to the top, in order, when it now opens on the first of them", async () => {
    browse.playlistGained("PL20", [track("c"), track("d")], saved("c", "c", "d"));
    await browse.settledPage(route);
    expect(shown().tracks.map((t) => t.id)).toEqual(rowIds("c", "d", "a", "b"));
    expect(shown().itemIds).toEqual(["new-c", "new-d", "S1", "S2"]);
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("are not added twice when a load already brought them", async () => {
    browse.playlistGained("PL20", [track("c")], saved("a", "c"));
    browse.playlistGained("PL20", [track("c")], saved("a", "c"));
    expect(shown().itemIds).toEqual(["S1", "S2", "new-c"]);
    expect(shown().trackCount).toBe(3);
  });

  it.each([
    ["it opens on a song that explains neither place", saved("z", "c")],
    ["YouTube did not say what it opens on", saved(null, "c")],
    ["YouTube did not name the rows", { ...saved("a"), items: [] }],
    ["the copy is missing songs added elsewhere", { ...saved("a", "c"), count: 5 }],
    ["YouTube did not say how many it holds", { ...saved("a", "c"), count: null }],
  ])("make it load again when %s", async (_, added) => {
    browse.playlistGained("PL20", [track("c")], added);
    await browse.settledPage(route);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("join a playlist whose count takes in songs that have no row", async () => {
    const page = { ...opened, trackCount: 5 };
    engine.playlist.mockClear().mockResolvedValue({ page, more: null });
    await browse.settledPage({ kind: "playlist", id: "PL23" });
    browse.playlistGained("PL23", [track("c")], { ...saved("a", "c"), count: 6 });
    expect(shownPlaylist("PL23").itemIds).toEqual(["S1", "S2", "new-c"]);
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["fill an empty playlist", 1, 1],
    ["make an empty copy load again when the playlist is not", 4, 2],
  ])("%s", async (_, count, fetches) => {
    const empty = { kind: "playlist", id: "PL22" } as const;
    engine.playlist.mockClear().mockResolvedValue({ page: playlistPage, more: null });
    await browse.settledPage(empty);
    browse.playlistGained("PL22", [track("c")], { ...saved("c", "c"), count });
    await browse.settledPage(empty);
    expect(engine.playlist).toHaveBeenCalledTimes(fetches);
  });

  it("make it load again when the song it opens on was saved to it again", async () => {
    browse.playlistGained("PL20", [track("a")], saved("a", "a"));
    await browse.settledPage(route);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("leave a copy already out of date to be fetched on the next visit", async () => {
    browse.playlistChanged("PL20");
    browse.playlistGained("PL20", [track("c")], saved("a", "c"));
    await browse.settledPage(route);
    expect(engine.playlist).toHaveBeenCalledTimes(2);
  });

  it("leave a playlist never opened uncached", () => {
    browse.playlistGained("PL21", [track("c")], saved("a", "c"));
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });
});

describe("a playlist changed on another device", () => {
  const route = { kind: "playlist", id: "PL30" } as const;
  const LATER = 60_000;
  const answer = (from: number, count: number, more: string | null, changes = {}) => ({
    page: {
      id: "PL30",
      title: "Mix",
      description: null,
      tracks: tracks(from, count),
      itemIds: ids(from, count),
      trackCount: more === null ? count : 3 * PAGE,
      ...changes,
    } as unknown as PlaylistPage,
    more,
  });
  const shown = () => shownPlaylist("PL30");
  const rename = (title: string) =>
    browse.patchPage(route, (p) =>
      p.kind === "playlist" ? { ...p, page: { ...p.page, title } } : p,
    );
  const open = async (page: ReturnType<typeof answer>) => {
    engine.playlist.mockResolvedValue(page);
    engine.playlistMore.mockImplementation(continuations(3, 50));
    browse.browseState(route);
    await vi.runAllTimersAsync();
    engine.playlist.mockClear();
    engine.playlistMore.mockClear();
  };
  const check = async () => {
    const done = browse.checkPlaylist("PL30");
    await vi.runAllTimersAsync();
    await done;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("costs one request when nothing changed, however long it is", async () => {
    await open(answer(0, PAGE, "1"));
    vi.advanceTimersByTime(LATER);
    await check();
    expect(engine.playlist).toHaveBeenCalledTimes(1);
    expect(engine.playlistMore).not.toHaveBeenCalled();
    expect(engine.releasePlaylistMore).toHaveBeenCalledExactlyOnceWith("1");
    expect(shown().tracks).toHaveLength(3 * PAGE);
  });

  it("keeps a mix's songs, which YouTube picks anew each time", async () => {
    engine.playlist.mockResolvedValue(answer(0, 5, null));
    browse.browseState({ kind: "playlist", id: "RDATpYa0tvhb2pE" });
    await vi.runAllTimersAsync();
    vi.advanceTimersByTime(LATER);
    await browse.checkPlaylist("RDATpYa0tvhb2pE");
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("is not looked at again soon after it loaded, was checked or was edited", async () => {
    await open(answer(0, 5, null));
    await check();
    expect(engine.playlist).not.toHaveBeenCalled();
    vi.advanceTimersByTime(LATER);
    await check();
    await check();
    expect(engine.playlist).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LATER);
    rename("Mine");
    await check();
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("takes a new title without loading the rows again", async () => {
    await open(answer(0, PAGE, "1"));
    vi.advanceTimersByTime(LATER);
    engine.playlist.mockResolvedValue(answer(0, PAGE, "1", { title: "Renamed" }));
    await check();
    expect(shown().title).toBe("Renamed");
    expect(shown().tracks).toHaveLength(3 * PAGE);
    expect(engine.playlistMore).not.toHaveBeenCalled();
  });

  it.each([
    ["songs were added", answer(0, 7, null)],
    ["songs were removed", answer(2, 3, null)],
    [
      "songs were reordered",
      answer(0, 5, null, { tracks: tracks(0, 5).toReversed(), itemIds: ids(0, 5).toReversed() }),
    ],
  ])("shows them when %s, from the page already fetched", async (_, changed) => {
    await open(answer(0, 5, null));
    vi.advanceTimersByTime(LATER);
    engine.playlist.mockResolvedValue(changed);
    await check();
    expect(shown().itemIds).toEqual(changed.page.itemIds);
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  it("loads a long one again when only its song count changed", async () => {
    await open(answer(0, PAGE, "1"));
    vi.advanceTimersByTime(LATER);
    engine.playlist.mockResolvedValue(answer(0, PAGE, "1", { trackCount: 301 }));
    await check();
    expect(engine.playlistMore).toHaveBeenCalledTimes(2);
    expect(engine.releasePlaylistMore).not.toHaveBeenCalled();
    expect(shown().trackCount).toBe(301);
  });

  it("drops the answer when the playlist was edited meanwhile", async () => {
    await open(answer(0, 5, null));
    vi.advanceTimersByTime(LATER);
    const done = browse.checkPlaylist("PL30");
    rename("Mine");
    await vi.runAllTimersAsync();
    await done;
    expect(shown().title).toBe("Mine");
  });

  it("leaves the page as it was when the check fails", async () => {
    await open(answer(0, 5, null));
    vi.advanceTimersByTime(LATER);
    engine.playlist.mockRejectedValue(new Error("offline"));
    await check();
    expect(shown()).toMatchObject({ title: "Mix", loadingMore: false, resume: undefined });
  });

  it("shows its new title and rows after Refresh", async () => {
    await open(answer(0, 5, null));
    engine.playlist.mockResolvedValue(answer(0, 7, null, { title: "Renamed" }));
    browse.refreshPlaylists();
    expect(engine.playlist).not.toHaveBeenCalled();
    const next = browse.settledPage(route);
    await vi.runAllTimersAsync();
    await next;
    expect(shown().title).toBe("Renamed");
    expect(shown().tracks).toHaveLength(7);
  });

  it("keeps a rename made just before a reload, which YouTube may not serve yet", async () => {
    await open(answer(0, 5, null));
    rename("Mine");
    browse.refreshPlaylists();
    const reload = browse.settledPage(route);
    await vi.runAllTimersAsync();
    await reload;
    expect(engine.playlist).toHaveBeenCalledTimes(1);
    expect(shown().title).toBe("Mine");
  });

  it("takes YouTube's title over a rename from a while ago", async () => {
    await open(answer(0, 5, null));
    rename("Mine");
    vi.advanceTimersByTime(LATER);
    browse.refreshPlaylists();
    const reload = browse.settledPage(route);
    await vi.runAllTimersAsync();
    await reload;
    expect(shown().title).toBe("Mix");
  });

  it("starts over on Refresh while it loads with nothing showing it", async () => {
    engine.playlist.mockResolvedValue(answer(0, PAGE, "1"));
    engine.playlistMore.mockImplementation(continuations(3, 50));
    browse.browseState(route);
    await vi.advanceTimersByTimeAsync(10);
    engine.playlist.mockResolvedValue(answer(0, PAGE, "1", { title: "Renamed" }));
    browse.refreshPlaylists();
    await vi.runAllTimersAsync();
    expect(engine.playlist).toHaveBeenCalledTimes(2);
    expect(shown()).toMatchObject({ title: "Renamed", loadingMore: false });
    expect(shown().tracks).toHaveLength(3 * PAGE);
  });

  it("keeps a rename made while Refresh loads", async () => {
    await open(answer(0, PAGE, "1"));
    const { stop } = follow("PL30");
    browse.refreshPlaylists();
    rename("Mine");
    await vi.runAllTimersAsync();
    expect(shown().title).toBe("Mine");
    stop();
  });
});
