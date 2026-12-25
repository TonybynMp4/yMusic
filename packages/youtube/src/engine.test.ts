import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaylistPage, SearchResults, VideoId } from "@ymusic/core";
import type { Innertube } from "youtubei.js";

import { openLibrarySongs, openPlaylist, type PlaylistMore } from "./browse.ts";
import { YouTubeEngine } from "./engine.ts";
import { fetchSignatureTimestamp, getPlaybackTracking } from "./history.ts";
import { searchMusic, type SearchMore } from "./search.ts";

vi.mock("./client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client.ts")>()),
  createYouTube: async () => ({}) as Innertube,
}));

vi.mock("./browse.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./browse.ts")>()),
  openPlaylist: vi.fn<typeof openPlaylist>(),
  openLibrarySongs: vi.fn<typeof openLibrarySongs>(),
}));

vi.mock("./search.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./search.ts")>()),
  searchMusic: vi.fn<typeof searchMusic>(),
}));

vi.mock("./history.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./history.ts")>()),
  fetchSignatureTimestamp: vi.fn<typeof fetchSignatureTimestamp>(),
  getPlaybackTracking: vi.fn<typeof getPlaybackTracking>(async () => null),
}));

const HOUR = 60 * 60 * 1000;
const song = "lYBUbBu4W08" as VideoId;

describe("the signature timestamp played() reports with", () => {
  let engine: YouTubeEngine;
  const timestamp = vi.mocked(fetchSignatureTimestamp);

  beforeEach(() => {
    vi.useFakeTimers();
    timestamp.mockReset().mockResolvedValue(20732);
    vi.mocked(getPlaybackTracking).mockClear();
    engine = new YouTubeEngine(globalThis.fetch);
    engine.setCookie("SID=test");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is fetched once and passed to every play report", async () => {
    await engine.played(song);
    await engine.played(song);
    expect(timestamp).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getPlaybackTracking).mock.calls.map((call) => call[2])).toEqual([
      20732, 20732,
    ]);
  });

  it("is fetched again once 12 hours have passed", async () => {
    await engine.played(song);
    vi.advanceTimersByTime(12 * HOUR - 1);
    await engine.played(song);
    expect(timestamp).toHaveBeenCalledTimes(1);

    timestamp.mockResolvedValue(20740);
    vi.advanceTimersByTime(1);
    await engine.played(song);
    expect(timestamp).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getPlaybackTracking).mock.calls.at(-1)?.[2]).toBe(20740);
  });

  it("is not kept when fetching it failed", async () => {
    timestamp.mockRejectedValueOnce(new Error("could not fetch the player script: 503"));
    await expect(engine.played(song)).rejects.toThrow("503");
    await engine.played(song);
    expect(timestamp).toHaveBeenCalledTimes(2);
  });

  it("is not fetched while signed out", async () => {
    engine.setCookie(null);
    expect(await engine.played(song)).toBeNull();
    expect(timestamp).not.toHaveBeenCalled();
  });
});

describe("continuation pools", () => {
  const emptyResults: SearchResults = { top: null, shelves: [], filters: [] };
  const emptyPage = {
    id: "LM",
    title: "Liked Music",
    tracks: [],
    itemIds: [],
  } as unknown as PlaylistPage;
  let engine: YouTubeEngine;

  beforeEach(() => {
    vi.mocked(openPlaylist).mockReset();
    vi.mocked(openLibrarySongs).mockReset();
    vi.mocked(searchMusic).mockReset();
    engine = new YouTubeEngine(globalThis.fetch);
    engine.setCookie("SID=test");
  });

  it("keeps playlist continuations when many searches are opened", async () => {
    const nextPlaylist = vi.fn<PlaylistMore>(async () => ({
      tracks: [],
      itemIds: [],
      more: null,
    }));
    vi.mocked(openPlaylist).mockResolvedValueOnce({ page: emptyPage, more: nextPlaylist });
    vi.mocked(searchMusic).mockImplementation(async () => ({
      results: emptyResults,
      more: async () => ({ results: emptyResults, more: null }),
    }));

    const playlist = await engine.playlist("LM");
    for (let i = 0; i < 20; i++) await engine.search(`query ${i}`, { filter: "songs" });

    await expect(engine.playlistMore(playlist.more!)).resolves.toEqual({
      tracks: [],
      itemIds: [],
      more: null,
    });
    expect(nextPlaylist).toHaveBeenCalledTimes(1);
  });

  it("keeps search continuations when many library or playlist pages are held", async () => {
    const nextSearch = vi.fn<SearchMore>(async () => ({ results: emptyResults, more: null }));
    vi.mocked(searchMusic).mockResolvedValueOnce({ results: emptyResults, more: nextSearch });
    vi.mocked(openLibrarySongs).mockImplementation(async () => ({
      tracks: [],
      sorts: [],
      sort: null,
      more: async () => ({ tracks: [], itemIds: [], more: null }),
    }));

    const search = await engine.search("daft punk", { filter: "songs" });
    for (let i = 0; i < 20; i++) await engine.librarySongs();

    await expect(engine.searchMore(search.more!)).resolves.toEqual({
      results: emptyResults,
      more: null,
    });
    expect(nextSearch).toHaveBeenCalledTimes(1);
  });

  it("still caps each pool independently at 16 held handles", async () => {
    vi.mocked(searchMusic).mockImplementation(async () => ({
      results: emptyResults,
      more: async () => ({ results: emptyResults, more: null }),
    }));

    const handles: string[] = [];
    for (let i = 0; i < 17; i++) {
      const { more } = await engine.search(`q${i}`, { filter: "songs" });
      handles.push(more!);
    }

    await expect(engine.searchMore(handles[0]!)).rejects.toThrow("expired");
    await expect(engine.searchMore(handles[1]!)).resolves.toEqual({
      results: emptyResults,
      more: null,
    });
  });
});
