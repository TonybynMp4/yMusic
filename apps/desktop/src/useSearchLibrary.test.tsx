// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { BrowseCard, PlaylistPage, Track, TrackId, VideoId } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { InteractionsProvider, type Interactions } from "./Interactions.tsx";
import { queryClient } from "./query.ts";
import { useRatings } from "./useRatings.ts";
import { likedMusicChanged } from "./useBrowse.ts";
import { forgetSaved, savedSongRated, useSaved } from "./useSavedLibrary.ts";
import { useSearchLibrary } from "./useSearchLibrary.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({
  librarySongs: vi.fn<Engine["librarySongs"]>(),
  libraryCards: vi.fn<Engine["libraryCards"]>(),
  playlist: vi.fn<Engine["playlist"]>(),
  playlistMore: vi.fn<Engine["playlistMore"]>(),
  rate: vi.fn<Engine["rate"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

function track(id: string, albumId: string | null = null): Track {
  return {
    id: `yt:${id}` as TrackId,
    title: id,
    artists: [],
    album: null,
    albumId,
    durationMs: 180_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

function albumCard(id: string): BrowseCard {
  return { kind: "album", id, title: id, subtitle: null, thumbnails: [] };
}

function playlistPage(tracks: Track[]): PlaylistPage {
  return {
    id: "LM",
    title: "Liked Music",
    subtitle: null,
    thumbnails: [],
    tracks,
    itemIds: tracks.map(() => null),
    saved: null,
    owner: null,
    description: null,
    privacy: null,
    trackCount: tracks.length,
    length: null,
    editable: false,
  };
}

function renderSearchLibrary(initialAccount: string | null) {
  let currentSync: ReturnType<typeof useRatings>["syncLiked"] = () => {};

  function Wrapper({ account, children }: { account: string | null; children: ReactNode }) {
    const ratings = useRatings(account);
    const interactions: Interactions = {
      signedIn: account !== null,
      play: () => {},
      enqueue: () => {},
      open: () => {},
      notify: () => {},
      libraryChanged: () => {},
      playlistCreated: () => {},
      playlistDeleted: () => {},
      ratingOf: ratings.ratingOf,
      rate: (videoId, value) => void ratings.rate(videoId, value),
    };
    return (
      <QueryClientProvider client={queryClient}>
        <InteractionsProvider value={interactions}>
          <SyncBridge syncLiked={ratings.syncLiked}>{children}</SyncBridge>
        </InteractionsProvider>
      </QueryClientProvider>
    );
  }

  function SyncBridge({
    syncLiked,
    children,
  }: {
    syncLiked: ReturnType<typeof useRatings>["syncLiked"];
    children: ReactNode;
  }) {
    currentSync = syncLiked;
    return <>{children}</>;
  }

  return renderHook(
    ({ account, query }: { account: string | null; query: string }) =>
      useSearchLibrary(account, currentSync, query),
    {
      initialProps: { account: initialAccount, query: "first" },
      wrapper: ({ children }) => <Wrapper account={initialAccount}>{children}</Wrapper>,
    },
  );
}

beforeEach(() => {
  localStorage.clear();
  queryClient.clear();
  engine.librarySongs
    .mockReset()
    .mockResolvedValue({ tracks: [], more: null, sorts: [], sort: null });
  engine.libraryCards.mockReset().mockResolvedValue({ cards: [], sorts: [], sort: null });
  engine.playlist.mockReset().mockResolvedValue({ page: playlistPage([]), more: null });
  engine.playlistMore.mockReset();
  engine.rate.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("useSearchLibrary", () => {
  it("loads nothing and returns null while signed out", () => {
    const { result } = renderSearchLibrary(null);
    expect(result.current.statusOf).toBeNull();
    expect(result.current.complete).toBe(false);
    expect(engine.librarySongs).not.toHaveBeenCalled();
    expect(engine.libraryCards).not.toHaveBeenCalled();
    expect(engine.playlist).not.toHaveBeenCalled();
  });

  it("streams library songs, saved albums and Liked Music progressively", async () => {
    let resolveSongsPage2: (value: Awaited<ReturnType<Engine["playlistMore"]>>) => void = () => {};
    let resolveLmPage2: (value: Awaited<ReturnType<Engine["playlistMore"]>>) => void = () => {};

    engine.librarySongs.mockResolvedValueOnce({
      tracks: [track("lib1")],
      more: "songs-2",
      sorts: [],
      sort: null,
    });
    engine.libraryCards.mockResolvedValueOnce({
      cards: [albumCard("MPREb_saved")],
      sorts: [],
      sort: null,
    });
    engine.playlist.mockResolvedValueOnce({
      page: playlistPage([track("lm1")]),
      more: "lm-2",
    });
    engine.playlistMore.mockImplementation((handle) => {
      if (handle === "songs-2") {
        return new Promise((resolve) => {
          resolveSongsPage2 = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveLmPage2 = resolve;
      });
    });

    const { result } = renderSearchLibrary("alice");

    await waitFor(() => {
      expect(result.current.statusOf?.(track("lib1"))).toBe("library");
      expect(result.current.statusOf?.(track("fromAlbum", "MPREb_saved"))).toBe("library");
      expect(result.current.statusOf?.(track("lm1"))).toBe("liked");
    });

    // Second pages have not arrived yet, and search was never blocked.
    expect(result.current.complete).toBe(false);
    expect(result.current.statusOf?.(track("lib2"))).toBe("none");
    expect(result.current.statusOf?.(track("lm2"))).toBe("none");

    act(() => {
      resolveSongsPage2({ tracks: [track("lib2")], itemIds: [null], more: null });
      resolveLmPage2({ tracks: [track("lm2")], itemIds: [null], more: null });
    });

    await waitFor(() => {
      expect(result.current.statusOf?.(track("lib2"))).toBe("library");
      expect(result.current.statusOf?.(track("lm2"))).toBe("liked");
      expect(result.current.complete).toBe(true);
    });
  });

  it("still classifies tracks from other sources when one library request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    engine.librarySongs.mockRejectedValueOnce(new Error("offline"));
    engine.libraryCards.mockResolvedValueOnce({
      cards: [albumCard("MPREb_saved")],
      sorts: [],
      sort: null,
    });
    engine.playlist.mockRejectedValueOnce(new Error("offline"));

    const { result } = renderSearchLibrary("alice");
    await waitFor(() => {
      expect(result.current.statusOf?.(track("fromAlbum", "MPREb_saved"))).toBe("library");
    });
    expect(result.current.statusOf?.(track("other"))).toBe("none");
    vi.restoreAllMocks();
  });

  it("resumes a Liked Music load that stopped short once for each new search", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    engine.playlist.mockResolvedValueOnce({ page: playlistPage([track("lm1")]), more: "lm-2" });
    engine.playlistMore.mockRejectedValueOnce(new Error("offline"));

    const { result, rerender } = renderSearchLibrary("alice");
    await waitFor(() => expect(engine.playlistMore).toHaveBeenCalledTimes(1));
    // Stopped short: nothing more is coming, so search counts the library as loaded.
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(result.current.statusOf?.(track("lm1"))).toBe("liked");

    engine.playlistMore.mockResolvedValueOnce({
      tracks: [track("lm2")],
      itemIds: [null],
      more: null,
    });
    rerender({ account: "alice", query: "second" });
    await waitFor(() => expect(result.current.statusOf?.(track("lm2"))).toBe("liked"));
    expect(engine.playlistMore).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("puts a like or unlike into Liked Music without downloading it again", async () => {
    engine.playlist.mockResolvedValue({
      page: { ...playlistPage([track("lm1"), track("lm2")]), trackCount: 2 },
      more: null,
    });
    const { result } = renderSearchLibrary("alice");
    await waitFor(() => expect(result.current.complete).toBe(true));

    act(() => likedMusicChanged(track("new"), "new" as VideoId, true));
    await waitFor(() => expect(result.current.statusOf?.(track("new"))).toBe("liked"));
    act(() => likedMusicChanged(track("lm1"), "lm1" as VideoId, false));
    await waitFor(() => expect(result.current.statusOf?.(track("lm1"))).toBe("none"));

    const shown = queryClient.getQueryData<{ page: { page: PlaylistPage } }>([
      "browse",
      "playlist",
      "LM",
    ])?.page.page;
    expect(shown?.tracks.map((t) => t.title)).toEqual(["new", "lm2"]);
    expect(shown?.trackCount).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(engine.playlist).toHaveBeenCalledTimes(1);
  });

  describe("library songs after a like", () => {
    const songs = (ids: string[], more: string | null = null) => ({
      tracks: ids.map((id) => track(id)),
      more,
      sorts: [],
      sort: null,
    });
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    it("does not download them again, and drops an unliked song", async () => {
      engine.librarySongs.mockResolvedValue(songs(["a"], "songs-2"));
      engine.playlistMore.mockResolvedValue({
        tracks: [track("b")],
        itemIds: [null],
        more: null,
      });
      const { result, unmount } = renderSearchLibrary("alice");
      await waitFor(() => expect(result.current.complete).toBe(true));
      expect(result.current.statusOf?.(track("b"))).toBe("library");

      act(() => savedSongRated("new" as VideoId, true));
      act(() => savedSongRated("b" as VideoId, false));
      await waitFor(() => expect(result.current.statusOf?.(track("b"))).toBe("none"));
      expect(result.current.statusOf?.(track("a"))).toBe("library");
      await settle();
      // Nor when the next search mounts.
      unmount();
      renderSearchLibrary("alice");
      await settle();
      expect(engine.librarySongs).toHaveBeenCalledTimes(1);
      expect(engine.playlistMore).toHaveBeenCalledTimes(1);
    });

    it("fetches them again when the Songs chip opens, and while it is open", async () => {
      const { result } = renderSearchLibrary("alice");
      await waitFor(() => expect(result.current.complete).toBe(true));
      act(() => savedSongRated("a" as VideoId, true));
      await settle();
      expect(engine.librarySongs).toHaveBeenCalledTimes(1);

      renderHook(() => useSaved("alice", "songs", ""), {
        wrapper: ({ children }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      });
      await waitFor(() => expect(engine.librarySongs).toHaveBeenCalledTimes(2));
      await settle();
      act(() => savedSongRated("b" as VideoId, true));
      await waitFor(() => expect(engine.librarySongs).toHaveBeenCalledTimes(3));
    });

    it("fetches them again on Refresh", async () => {
      const { result } = renderSearchLibrary("alice");
      await waitFor(() => expect(result.current.complete).toBe(true));
      act(() => forgetSaved(undefined, { refresh: true }));
      await waitFor(() => expect(engine.librarySongs).toHaveBeenCalledTimes(2));
    });

    it("still loads every page when the like comes before the first one", async () => {
      let answer: (value: Awaited<ReturnType<Engine["librarySongs"]>>) => void = () => {};
      engine.librarySongs.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      engine.playlistMore.mockResolvedValue({
        tracks: [track("b")],
        itemIds: [null],
        more: null,
      });
      const { result } = renderSearchLibrary("alice");
      await waitFor(() => expect(engine.librarySongs).toHaveBeenCalledTimes(1));
      act(() => savedSongRated("x" as VideoId, true));
      act(() => answer(songs(["a"], "songs-2")));
      await waitFor(() => expect(result.current.statusOf?.(track("b"))).toBe("library"));
    });
  });
});
