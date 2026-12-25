// @vitest-environment jsdom
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { PlaylistPage, SearchResults, Track, TrackId, VideoId } from "@ymusic/core";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { BrowseActions } from "./Browse.tsx";
import type { engine as realEngine } from "./engine.ts";
import { InteractionsProvider, type Interactions } from "./Interactions.tsx";
import { queryClient } from "./query.ts";
import { YouTubeResults } from "./Search.tsx";
import { useRatings } from "./useRatings.ts";
import type { YouTubeSearchState } from "./useYouTubeSearch.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({
  librarySongs: vi.fn<Engine["librarySongs"]>(),
  libraryCards: vi.fn<Engine["libraryCards"]>(),
  playlist: vi.fn<Engine["playlist"]>(),
  playlistMore: vi.fn<Engine["playlistMore"]>(),
  rate: vi.fn<Engine["rate"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

function track(id: string, title: string, albumId: string | null = null): Track {
  return {
    id: `yt:${id}` as TrackId,
    title,
    artists: [{ name: "Artist", channelId: null }],
    album: albumId ? "Saved Album" : null,
    albumId,
    durationMs: 180_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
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

const actions: BrowseActions = {
  currentId: null,
  playing: false,
  onToggle: () => {},
  onPlay: () => {},
  onOpen: () => {},
};

function searchState(results: SearchResults): YouTubeSearchState {
  return {
    results,
    // Matches every sample row's title, so relevance never holds one back here.
    query: "song track",
    pages: [results],
    loading: false,
    error: null,
    filter: null,
    setFilter: () => {},
    filters: results.filters,
    hasMore: false,
    loadingMore: false,
    loadMore: () => {},
    submit: () => {},
    record: () => {},
  };
}

/** The harness's `rate`, for rating a song as a row's menu would. */
let rateSong: ReturnType<typeof useRatings>["rate"] = async () => {};

function Harness({ account, results }: { account: string | null; results: SearchResults }) {
  const ratings = useRatings(account);
  useEffect(() => {
    rateSong = ratings.rate;
  }, [ratings.rate]);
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
      <TooltipProvider delay={0}>
        <InteractionsProvider value={interactions}>
          <YouTubeResults
            youtube={searchState(results)}
            actions={actions}
            account={account}
            syncLiked={ratings.syncLiked}
          />
        </InteractionsProvider>
      </TooltipProvider>
    </QueryClientProvider>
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

describe("YouTubeResults library prioritization and indicators", () => {
  const sampleResults: SearchResults = {
    top: {
      item: { kind: "track", track: track("topHit", "Top Non-Library Hit") },
      tracks: [track("topOther", "Top Related"), track("liked1", "Liked Track")],
    },
    shelves: [
      {
        kind: "tracks",
        filter: "songs",
        tracks: [
          track("plain1", "Plain Song"),
          track("saved1", "Saved Song"),
          track("liked1", "Liked Track"),
        ],
      },
    ],
    filters: ["songs"],
  };

  it("shows search results immediately without blocking on library loading and updates as data arrives", async () => {
    let finishSongs: (value: Awaited<ReturnType<Engine["librarySongs"]>>) => void = () => {};
    let finishLm: (value: Awaited<ReturnType<Engine["playlist"]>>) => void = () => {};

    engine.librarySongs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSongs = resolve;
        }),
    );
    engine.playlist.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLm = resolve;
        }),
    );

    render(<Harness account="alice" results={sampleResults} />);

    // Results render right away while library requests are still pending.
    expect(screen.getByText("Top Non-Library Hit")).toBeTruthy();
    const songButtons = () =>
      screen.getByText("Songs").closest("section")!.querySelectorAll("button.block");
    expect([...songButtons()].map((el) => el.textContent)).toEqual([
      "Plain Song",
      "Saved Song",
      "Liked Track",
    ]);

    act(() => {
      finishSongs({ tracks: [track("saved1", "Saved Song")], more: null, sorts: [], sort: null });
      finishLm({ page: playlistPage([track("liked1", "Liked Track")]), more: null });
    });

    await waitFor(() => {
      expect([...songButtons()].map((el) => el.textContent)).toEqual([
        "Liked Track",
        "Saved Song",
        "Plain Song",
      ]);
    });

    // Top result keeps the obvious non-library top hit first, while prioritizing top.tracks.
    const topButtons = screen
      .getByText("Top result")
      .closest("section")!
      .querySelectorAll("button.block");
    expect([...topButtons].map((el) => el.textContent)).toEqual([
      "Top Non-Library Hit",
      "Liked Track",
      "Top Related",
    ]);

    // Clear visual indicators with accessible labels for tooltips.
    expect(screen.getAllByLabelText("In Liked Music").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("In your library").length).toBe(1);
  });

  it("keeps the order once the library has loaded, even when a song is liked", async () => {
    engine.librarySongs.mockResolvedValueOnce({
      tracks: [track("saved1", "Saved Song")],
      more: null,
      sorts: [],
      sort: null,
    });
    engine.playlist.mockResolvedValueOnce({
      page: playlistPage([track("liked1", "Liked Track")]),
      more: null,
    });
    render(<Harness account="alice" results={sampleResults} />);
    const songButtons = () =>
      [...screen.getByText("Songs").closest("section")!.querySelectorAll("button.block")].map(
        (el) => el.textContent,
      );
    await waitFor(() => expect(songButtons()).toEqual(["Liked Track", "Saved Song", "Plain Song"]));

    await act(async () => {
      await rateSong("plain1" as VideoId, "like");
    });
    expect(screen.getAllByLabelText("In Liked Music").length).toBeGreaterThan(1);
    expect(songButtons()).toEqual(["Liked Track", "Saved Song", "Plain Song"]);
  });

  it("shows no badges and keeps raw order while signed out", () => {
    render(<Harness account={null} results={sampleResults} />);

    const songButtons = screen
      .getByText("Songs")
      .closest("section")!
      .querySelectorAll("button.block");
    expect([...songButtons].map((el) => el.textContent)).toEqual([
      "Plain Song",
      "Saved Song",
      "Liked Track",
    ]);
    expect(screen.queryByLabelText("In Liked Music")).toBeNull();
    expect(screen.queryByLabelText("In your library")).toBeNull();
  });
});
