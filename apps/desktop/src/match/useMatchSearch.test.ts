// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { TrackId, type SearchResults, type Track } from "@ymusic/core";
import type { MatcherPick, ReviewSong } from "@ymusic/ipc";

import type { engine as realEngine } from "../engine.ts";
import type { LibraryLookup } from "../matchReview.ts";
import { needsSearch, useMatchSearch } from "./useMatchSearch.ts";

type Engine = typeof realEngine;
type Found = Awaited<ReturnType<Engine["search"]>>;

const engine = vi.hoisted(() => ({
  search: vi.fn<Engine["search"]>(),
  searchMore: vi.fn<Engine["searchMore"]>(),
  trackInfo: vi.fn<Engine["trackInfo"]>(),
}));
const matcherPick = vi.hoisted(() => vi.fn<() => Promise<MatcherPick>>());
vi.mock("../engine.ts", () => ({ engine }));
vi.mock("@ymusic/ipc", async (original) => ({
  ...(await original<typeof import("@ymusic/ipc")>()),
  matcherPick,
}));

const RATE_LIMIT = new Error("Request to https://example.test failed with status code 429");
const LOOKUP: LibraryLookup = {
  signedIn: false,
  likedIds: new Set(),
  libraryIds: new Set(),
  savedAlbumIds: new Set(),
  ratingOf: () => null,
};

function track(id: string): Track {
  return {
    id: TrackId.parse(`yt:${id.padEnd(11, "_")}`),
    title: id,
    artists: [{ name: "Artist", channelId: null }],
    album: null,
    albumId: null,
    durationMs: 200_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

function item(name: string): ReviewSong {
  return {
    song: {
      id: track(name).id,
      title: name,
      artists: [{ name: "Artist", channelId: null }],
      album: null,
      albumId: null,
      durationMs: 200_000,
      cover: null,
    },
    kind: "video",
    listens: 3,
    listenedMs: 600_000,
  } as ReviewSong;
}

const items = (count: number) => Array.from({ length: count }, (_, n) => item(`song${n}`));

function found(id = "found", more: string | null = null): Found {
  const shelves = [{ kind: "tracks", tracks: [track(id)] }];
  return { results: { top: null, shelves, filters: [] } as unknown as SearchResults, more };
}

const matched: MatcherPick = {
  choiceId: track("found").id,
  choiceIndex: 0,
  reason: "rule",
  confidence: 1,
  noneScore: 0,
  scores: [null],
  elapsedMs: 1,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const lookupRef = { current: LOOKUP };
const render = () => renderHook(() => useMatchSearch(lookupRef, false));

/** How many searches were for `name`. */
const searches = (name: string) =>
  engine.search.mock.calls.filter(([query]) => query.endsWith(name)).length;

beforeEach(() => {
  engine.search.mockReset().mockResolvedValue(found());
  engine.searchMore.mockReset();
  engine.trackInfo.mockReset().mockResolvedValue(null);
  matcherPick.mockReset().mockResolvedValue(matched);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("cancelling a search", () => {
  it("frees rows a stopped batch was still searching, for the next batch to take", async () => {
    const pending = deferred<Found>();
    engine.search.mockReturnValue(pending.promise);
    const { result } = render();
    const list = items(3);

    act(() => void result.current.runBatch(list, 10));
    await waitFor(() => expect(Object.keys(result.current.rows)).toHaveLength(3));
    act(() => result.current.stopBatch());
    expect(result.current.rows).toEqual({});
    expect(result.current.batchProgress).toBeNull();

    // The answers arriving late change nothing and never reach the model.
    await act(async () => pending.resolve(found()));
    expect(result.current.rows).toEqual({});
    expect(matcherPick).not.toHaveBeenCalled();

    engine.search.mockResolvedValue(found());
    await act(() => result.current.runBatch(list, 10));
    expect(Object.values(result.current.rows).map((row) => row.loading)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("puts back the results a row had before a cancelled search", async () => {
    const { result } = render();
    const song = item("song");
    await act(async () => void (await result.current.searchOne(song)));
    const before = result.current.rows[song.song.id]!;

    engine.search.mockReturnValue(deferred<Found>().promise);
    act(() => void result.current.searchOne(song, { overrideQuery: "other" }));
    expect(result.current.rows[song.song.id]?.loading).toBe(true);
    act(() => result.current.cancelAll());

    const after = result.current.rows[song.song.id]!;
    expect(after).toEqual({ ...before, seq: after.seq });
    expect(after.pick).toEqual(matched);
  });

  it("stops row and batch searches on close, before they ask for the model", async () => {
    const pending = deferred<Found>();
    engine.search.mockReturnValue(pending.promise);
    const { result } = render();
    act(() => {
      void result.current.searchOne(item("byhand"));
      void result.current.runBatch(items(2), 10);
    });
    await waitFor(() => expect(Object.keys(result.current.rows)).toHaveLength(3));

    act(() => result.current.cancelAll());
    await act(async () => pending.resolve(found()));
    expect(result.current.rows).toEqual({});
    expect(matcherPick).not.toHaveBeenCalled();
  });

  it("keeps the newest of two searches for one row", async () => {
    const first = deferred<Found>();
    engine.search.mockReturnValueOnce(first.promise).mockResolvedValueOnce(found("newer"));
    const { result } = render();
    const song = item("song");
    act(() => void result.current.searchOne(song));
    await act(async () => void (await result.current.searchOne(song, { overrideQuery: "b" })));
    await act(async () => first.resolve(found("older")));
    expect(result.current.rows[song.song.id]?.candidates[0]?.title).toBe("newer");
    expect(result.current.rows[song.song.id]?.loading).toBe(false);
  });
});

describe("rate limits and retries", () => {
  it.each([
    ["the song search", () => engine.search.mockRejectedValue(RATE_LIMIT)],
    ["the track's own details", () => engine.trackInfo.mockRejectedValue(RATE_LIMIT)],
    [
      "the Videos search",
      () => {
        matcherPick.mockResolvedValue({ ...matched, choiceId: null, reason: "none" });
        engine.search.mockImplementation((_query, options) =>
          options?.filter === "videos" ? Promise.reject(RATE_LIMIT) : Promise.resolve(found()),
        );
      },
    ],
  ])("stops the batch when %s is turned away", async (_what, arrange) => {
    arrange();
    const { result } = render();
    await act(() => result.current.runBatch(items(10), 10));
    expect(result.current.batchNotice).toContain("rate limit");
    expect(result.current.batchProgress).toBeNull();
    expect(Object.values(result.current.rows).some((row) => row.loading)).toBe(false);
    expect(searches("song9")).toBe(0);
  });

  it("carries on when a track's own details fail some other way", async () => {
    engine.trackInfo.mockRejectedValue(new Error("offline"));
    const { result } = render();
    await act(() => result.current.runBatch(items(3), 10));
    expect(result.current.batchNotice).toBeNull();
    expect(Object.values(result.current.rows).every((row) => row.error === null)).toBe(true);
  });

  it("searches a failed row again in the next batch, after the new ones", async () => {
    engine.search.mockRejectedValueOnce(new Error("offline"));
    const { result } = render();
    const [failed, fresh] = [item("failed"), item("fresh")];
    await act(() => result.current.runBatch([failed], 10));
    expect(result.current.rows[failed.song.id]?.error).toBe("offline");
    expect(needsSearch(result.current.rows[failed.song.id])).toBe(true);

    await act(() => result.current.runBatch([failed, fresh], 1));
    expect(searches("fresh")).toBe(1);
    await act(() => result.current.runBatch([failed, fresh], 10));
    expect(result.current.rows[failed.song.id]?.error).toBeNull();
    expect(searches("fresh")).toBe(1);
  });
});

describe("rows resolved during a batch", () => {
  it("skips one linked while its paced start was waiting", async () => {
    vi.useFakeTimers();
    const { result } = render();
    const list = items(14);
    let batch!: Promise<void>;
    act(() => void (batch = result.current.runBatch(list, 14)));
    // The first ten run at once; the rest wait their turn.
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(searches("song13")).toBe(0);
    act(() => result.current.clearRow(list[13]!.song.id));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await batch;
    });
    expect(searches("song12")).toBe(1);
    expect(searches("song13")).toBe(0);
    expect(result.current.rows[list[13]!.song.id]).toBeUndefined();
  });

  it("searches a resolved row again once the review list has it back", async () => {
    const { result } = render();
    const song = item("song");
    act(() => result.current.clearRow(song.song.id));
    act(() => result.current.syncUnmatched([]));
    await act(() => result.current.runBatch([song], 10));
    expect(searches("song")).toBe(0);

    act(() => result.current.syncUnmatched([song]));
    await act(() => result.current.runBatch([song], 10));
    expect(searches("song")).toBe(1);
  });
});

describe("loading more results", () => {
  it.each([
    ["offline", "Could not load more results: offline", "next"],
    ["this search page has expired; open it again", "Search session expired", null],
  ])("says what went wrong (%s)", async (message, shown, more) => {
    engine.search.mockResolvedValue(found("found", "next"));
    engine.searchMore.mockRejectedValue(new Error(message));
    const { result } = render();
    const song = item("song");
    await act(async () => void (await result.current.searchOne(song)));
    await act(() => result.current.loadMoreCandidates(song.song.id));
    const row = result.current.rows[song.song.id]!;
    expect(row.moreError).toContain(shown);
    expect(row.more).toBe(more);
    expect(row.loadingMore).toBe(false);
  });
});
