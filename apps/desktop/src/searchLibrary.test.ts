import { describe, expect, it } from "vitest";
import type { BrowseCard, SearchResults, Track, TrackId, VideoId } from "@ymusic/core";
import type { Rating } from "@ymusic/youtube/host";

import {
  combineSearchPages,
  prioritizeResults,
  prioritizeTracks,
  songLibraryStatus,
  type LibraryMembership,
} from "./searchLibrary.ts";

function track(id: string, albumId: string | null = null): Track {
  return {
    id: id as TrackId,
    title: id,
    artists: [{ name: "Artist", channelId: null }],
    album: albumId ? `Album ${albumId}` : null,
    albumId,
    durationMs: 180_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

function membership(
  options: {
    liked?: string[];
    disliked?: string[];
    library?: string[];
    albums?: string[];
    signedOut?: boolean;
  } = {},
): LibraryMembership {
  const liked = new Set(options.liked ?? []);
  const disliked = new Set(options.disliked ?? []);
  return {
    libraryVideoIds: new Set((options.library ?? []) as VideoId[]),
    savedAlbumIds: new Set(options.albums ?? []),
    ratingOf: (videoId) => {
      if (options.signedOut) return null;
      if (liked.has(videoId)) return "like";
      if (disliked.has(videoId)) return "dislike";
      return "none";
    },
  };
}

describe("songLibraryStatus", () => {
  it("classifies liked songs, library songs, saved album tracks and others", () => {
    const m = membership({
      liked: ["liked1"],
      library: ["liked1", "saved1"],
      albums: ["MPREb_saved"],
      disliked: ["disliked1"],
    });
    expect(songLibraryStatus(track("yt:liked1"), m)).toBe("liked");
    expect(songLibraryStatus(track("yt:saved1"), m)).toBe("library");
    expect(songLibraryStatus(track("yt:fromAlbum", "MPREb_saved"), m)).toBe("library");
    expect(songLibraryStatus(track("yt:other", "MPREb_other"), m)).toBe("none");
    expect(songLibraryStatus(track("yt:disliked1", "MPREb_saved"), m)).toBe("none");
    expect(songLibraryStatus(track("local:abc"), m)).toBe("none");
  });

  it("returns none for every track while signed out", () => {
    const m = membership({ liked: ["a"], library: ["b"], albums: ["alb"], signedOut: true });
    expect(songLibraryStatus(track("yt:a"), m)).toBe("none");
    expect(songLibraryStatus(track("yt:b"), m)).toBe("none");
    expect(songLibraryStatus(track("yt:c", "alb"), m)).toBe("none");
  });
});

describe("prioritizeTracks", () => {
  it("puts liked songs first, then library songs, keeping YouTube order within each group", () => {
    const m = membership({
      liked: ["l1", "l2"],
      library: ["s1"],
      albums: ["alb"],
      disliked: ["d1"],
    });
    const list = [
      track("yt:o1"),
      track("yt:s1"),
      track("yt:d1", "alb"),
      track("yt:l1"),
      track("yt:a1", "alb"),
      track("yt:o2"),
      track("yt:l2"),
    ];
    const sorted = prioritizeTracks(list, (t) => songLibraryStatus(t, m));
    expect(sorted.map((t) => t.id)).toEqual([
      "yt:l1",
      "yt:l2",
      "yt:s1",
      "yt:a1",
      "yt:o1",
      "yt:d1",
      "yt:o2",
    ]);
  });
});

describe("prioritizeResults", () => {
  const m = membership({ liked: ["l1"], library: ["s1"] });
  const statusOf = (t: Track) => songLibraryStatus(t, m);
  const card: BrowseCard = {
    kind: "artist",
    id: "UC1",
    title: "Artist",
    subtitle: null,
    thumbnails: [],
  };

  it("keeps a non-library top track first while prioritizing top.tracks and track shelves", () => {
    const results: SearchResults = {
      top: {
        item: { kind: "track", track: track("yt:topHit") },
        tracks: [track("yt:o1"), track("yt:s1"), track("yt:l1")],
      },
      shelves: [
        { kind: "cards", filter: "albums", cards: [{ ...card, kind: "album", id: "MPREb_1" }] },
        {
          kind: "tracks",
          filter: "songs",
          tracks: [track("yt:o2"), track("yt:s1"), track("yt:l1")],
        },
        {
          kind: "tracks",
          filter: "videos",
          tracks: [track("yt:v1"), track("yt:l1")],
        },
      ],
      filters: ["songs", "videos", "albums"],
    };

    const prioritized = prioritizeResults(results, statusOf);
    expect(prioritized.top?.item).toEqual(results.top?.item);
    expect(prioritized.top?.tracks.map((t) => t.id)).toEqual(["yt:l1", "yt:s1", "yt:o1"]);
    expect(prioritized.shelves.map((s) => s.filter)).toEqual(["albums", "songs", "videos"]);
    const songs = prioritized.shelves[1];
    const videos = prioritized.shelves[2];
    expect(songs?.kind === "tracks" ? songs.tracks.map((t) => t.id) : []).toEqual([
      "yt:l1",
      "yt:s1",
      "yt:o2",
    ]);
    expect(videos?.kind === "tracks" ? videos.tracks.map((t) => t.id) : []).toEqual([
      "yt:l1",
      "yt:v1",
    ]);
  });

  it("keeps a top result card and prioritizes its songs", () => {
    const results: SearchResults = {
      top: {
        item: { kind: "card", card },
        tracks: [track("yt:o1"), track("yt:l1"), track("yt:s1")],
      },
      shelves: [],
      filters: [],
    };
    const prioritized = prioritizeResults(results, statusOf);
    expect(prioritized.top?.item).toEqual({ kind: "card", card });
    expect(prioritized.top?.tracks.map((t) => t.id)).toEqual(["yt:l1", "yt:s1", "yt:o1"]);
  });

  it("prioritizes filtered chip pages independently when combined", () => {
    const page1: SearchResults = {
      top: null,
      shelves: [{ kind: "tracks", filter: "songs", tracks: [track("yt:p1a"), track("yt:s1")] }],
      filters: [],
    };
    const page2: SearchResults = {
      top: null,
      shelves: [{ kind: "tracks", filter: "songs", tracks: [track("yt:p2a"), track("yt:l1")] }],
      filters: [],
    };
    const combined = combineSearchPages(
      [page1, page2].map((page) => prioritizeResults(page, statusOf)),
    );
    const shelf = combined?.shelves[0];
    expect(shelf?.kind === "tracks" ? shelf.tracks.map((t) => t.id) : []).toEqual([
      "yt:s1",
      "yt:p1a",
      "yt:l1",
      "yt:p2a",
    ]);
  });

  it("does not mutate the original rating lookup", () => {
    const rating: Rating = "none";
    expect(
      songLibraryStatus(track("yt:x"), {
        libraryVideoIds: new Set(),
        savedAlbumIds: new Set(),
        ratingOf: () => rating,
      }),
    ).toBe("none");
  });
});
