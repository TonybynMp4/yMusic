import { describe, expect, it } from "vitest";
import type { BrowseCard, SearchResults, Track, TrackId, VideoId } from "@ymusic/core";

import {
  combineSearchPages,
  prioritizeResults,
  prioritizeTracks,
  searchMatcher,
  searchRelevance,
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

const anything = () => 1;

function song(id: string, title: string, artist: string, album: string | null = null): Track {
  return { ...track(id), title, album, artists: [{ name: artist, channelId: null }] };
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
    const sorted = prioritizeTracks(list, (t) => songLibraryStatus(t, m), anything);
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

    const prioritized = prioritizeResults(results, statusOf, anything);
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
    const prioritized = prioritizeResults(results, statusOf, anything);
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
      [page1, page2].map((page) => prioritizeResults(page, statusOf, anything)),
    );
    const shelf = combined?.shelves[0];
    expect(shelf?.kind === "tracks" ? shelf.tracks.map((t) => t.id) : []).toEqual([
      "yt:s1",
      "yt:p1a",
      "yt:l1",
      "yt:p2a",
    ]);
  });
});

describe("searchRelevance", () => {
  it("matches meaningful words against the title, artists and album", () => {
    const relevance = searchRelevance("Bad Omens - What do you want from me?");
    expect(relevance(song("yt:a", "What Do You Want From Me?", "Bad Omens"))).toBe(3);
    expect(relevance(song("yt:b", "Just Pretend", "Bad Omens"))).toBe(2);
    // Shares only stopwords ("you", "what") with the query.
    expect(relevance(song("yt:c", "Can You Feel My Heart", "Bring Me The Horizon"))).toBe(0);
    expect(relevance(song("yt:d", "Take Me Back To Eden", "Sleep Token"))).toBe(0);
  });

  it("matches the start of a word, ignoring case and accents", () => {
    const relevance = searchRelevance("beyonce halo");
    expect(relevance(song("yt:a", "Crazy in Love", "Beyonc\u00e9"))).toBe(1);
    expect(searchRelevance("bad ome")(song("yt:b", "Like A Villain", "Bad Omens"))).toBe(2);
    expect(searchRelevance("eden")(song("yt:c", "Edenic", "Someone"))).toBe(1);
    expect(searchRelevance("eden")(song("yt:d", "Garden", "Someone"))).toBe(0);
  });

  it("matches a word in the album", () => {
    const relevance = searchRelevance("vessel");
    expect(relevance(song("yt:a", "Car Radio", "Twenty One Pilots", "Vessel"))).toBe(1);
  });

  it("matches scripts without spaces as substrings", () => {
    const relevance = searchRelevance("\u591c\u306b\u99c6\u3051\u308b");
    expect(relevance(song("yt:a", "\u591c\u306b\u99c6\u3051\u308b", "YOASOBI"))).toBe(1);
    expect(relevance(song("yt:b", "\u7fa4\u9752", "YOASOBI"))).toBe(0);
  });

  it("matches nothing when the query has no meaningful word", () => {
    expect(searchRelevance("you me")(song("yt:a", "You and Me", "Someone"))).toBe(0);
    expect(searchRelevance("")(song("yt:b", "Anything", "Someone"))).toBe(0);
  });
});

describe("prioritizeTracks relevance", () => {
  it("leaves liked genre filler in YouTube's place and boosts only matching library songs", () => {
    const m = membership({ liked: ["filler1", "filler2", "match"], library: ["saved"] });
    const list = [
      song("yt:hit", "What Do You Want From Me?", "Bad Omens"),
      song("yt:other", "Artificial Suicide", "Bad Omens"),
      song("yt:filler1", "Take Me Back To Eden", "Sleep Token"),
      song("yt:match", "Just Pretend", "Bad Omens"),
      song("yt:filler2", "Can You Feel My Heart", "Bring Me The Horizon"),
      song("yt:saved", "The Death of Peace of Mind", "Bad Omens"),
    ];
    const sorted = prioritizeTracks(
      list,
      (t) => songLibraryStatus(t, m),
      searchRelevance("Bad Omens - What do you want from me?"),
    );
    expect(sorted.map((t) => t.id)).toEqual([
      "yt:hit",
      "yt:match",
      "yt:saved",
      "yt:other",
      "yt:filler1",
      "yt:filler2",
    ]);
  });

  it("keeps a song that matches more of the query above a liked one that matches less", () => {
    const m = membership({ liked: ["uprising"], library: ["resistance"] });
    const sorted = prioritizeTracks(
      [
        song("yt:hush", "Hush", "Muse"),
        song("yt:unravelling", "Unravelling", "Muse"),
        song("yt:resistance", "Resistance", "Muse"),
        song("yt:uprising", "Uprising", "Muse"),
      ],
      (t) => songLibraryStatus(t, m),
      searchRelevance("muse hush"),
    );
    expect(sorted.map((t) => t.id)).toEqual([
      "yt:hush",
      "yt:uprising",
      "yt:resistance",
      "yt:unravelling",
    ]);
  });

  it("lifts a liked song past a liked one that matches fewer words", () => {
    const m = membership({ liked: ["impose", "love", "bad"] });
    const sorted = prioritizeTracks(
      [
        song("yt:impose", "Impose", "Bad Omens"),
        song("yt:careful", "Careful What You Wish For", "Bad Omens"),
        song("yt:love", "The Love You Want", "Sleep Token"),
        song("yt:bad", "bad decisions", "Bad Omens"),
      ],
      (t) => songLibraryStatus(t, m),
      searchRelevance("bad omens what do you want from me"),
    );
    expect(sorted.map((t) => t.id)).toEqual(["yt:impose", "yt:bad", "yt:careful", "yt:love"]);
  });
});

describe("prioritizeResults top result", () => {
  const m = membership({ liked: ["liked"] });
  const statusOf = (t: Track) => songLibraryStatus(t, m);
  // Songs under a top result card come without artists, as YouTube lists them.
  const bare = (id: string, title: string) => ({ ...song(id, title, ""), artists: [] });
  const artistCard: BrowseCard = {
    kind: "artist",
    id: "UCboston",
    title: "Boston Manor",
    subtitle: "Artist",
    thumbnails: [],
  };

  it("counts every song under a matching top result as a match", () => {
    const results: SearchResults = {
      top: {
        item: { kind: "card", card: artistCard },
        tracks: [bare("yt:a", "Algorithm (Acoustic)"), bare("yt:liked", "Liquid")],
      },
      shelves: [],
      filters: [],
    };
    const prioritized = prioritizeResults(results, statusOf, searchMatcher("boston manor"));
    expect(prioritized.top?.tracks.map((t) => t.id)).toEqual(["yt:liked", "yt:a"]);
  });

  it("leaves the songs under a top result that does not match in YouTube's order", () => {
    const results: SearchResults = {
      top: {
        item: { kind: "card", card: artistCard },
        tracks: [bare("yt:a", "Algorithm (Acoustic)"), bare("yt:liked", "Liquid")],
      },
      shelves: [],
      filters: [],
    };
    const prioritized = prioritizeResults(results, statusOf, searchMatcher("sleep token"));
    expect(prioritized.top?.tracks.map((t) => t.id)).toEqual(["yt:a", "yt:liked"]);
  });
});
