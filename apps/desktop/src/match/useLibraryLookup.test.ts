import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackId } from "@ymusic/core";

import type { engine as realEngine } from "../engine.ts";
import { queryClient } from "../query.ts";
import { loadLikedTrackIds } from "./useLibraryLookup.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({
  playlist: vi.fn<Engine["playlist"]>(),
  playlistMore: vi.fn<Engine["playlistMore"]>(),
}));
vi.mock("../engine.ts", () => ({ engine }));

const KEY = ["match-review-liked", "me"];
const tracks = (...ids: string[]) => ids.map((id) => ({ id: id as TrackId }));

function load(controller = new AbortController(), account = { current: "me" as string | null }) {
  return loadLikedTrackIds("me", controller.signal, account);
}

beforeEach(() => {
  queryClient.clear();
  engine.playlist.mockReset().mockResolvedValue({
    page: { tracks: tracks("yt:1") },
    more: "next",
  } as unknown as Awaited<ReturnType<Engine["playlist"]>>);
  engine.playlistMore.mockReset().mockResolvedValue({
    tracks: tracks("yt:2"),
    more: null,
  } as unknown as Awaited<ReturnType<Engine["playlistMore"]>>);
});

describe("loading Liked Music", () => {
  it("shows the first page as incomplete, then returns every page", async () => {
    const all = load();
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(KEY)).toMatchObject({ ids: ["yt:1"], complete: false }),
    );
    expect(await all).toEqual({ ids: ["yt:1", "yt:2"], complete: true, partialError: null });
  });

  it("throws when aborted part way, so the start is not cached as the whole list", async () => {
    const controller = new AbortController();
    engine.playlistMore.mockImplementation(() => {
      controller.abort();
      return Promise.resolve({ tracks: tracks("yt:2"), itemIds: [], more: "after" } as never);
    });
    await expect(load(controller)).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.playlistMore).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(KEY)).toMatchObject({ complete: false });
  });

  it("throws when the account changes during either request", async () => {
    const account = { current: "me" as string | null };
    engine.playlistMore.mockImplementation(() => {
      account.current = "someone else";
      return Promise.reject(new Error("signed out"));
    });
    await expect(load(undefined, account)).rejects.toMatchObject({ name: "AbortError" });
    await expect(load(undefined, account)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("keeps what loaded before an error, marked incomplete", async () => {
    engine.playlistMore.mockRejectedValue(new Error("offline"));
    const result = await load();
    expect(result).toMatchObject({ ids: ["yt:1"], complete: false });
    expect(result.partialError).toContain("offline");
  });

  it("leaves a full list in place while it loads again", async () => {
    const full = { ids: ["yt:1", "yt:2"], complete: true, partialError: null };
    queryClient.setQueryData(KEY, full);
    const seen: unknown[] = [];
    engine.playlistMore.mockImplementation(() => {
      seen.push(queryClient.getQueryData(KEY));
      return Promise.reject(new Error("offline"));
    });
    await load();
    expect(seen).toEqual([full]);
  });
});
