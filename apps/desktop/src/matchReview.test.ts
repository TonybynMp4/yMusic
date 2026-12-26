import { describe, expect, it } from "vitest";
import { TrackId, type SearchResults, type Track } from "@ymusic/core";

import type { LinkedGroup, MatcherPick, MatchReason } from "@ymusic/ipc";
import {
  defaultSearchQuery,
  groupBreakdown,
  libraryStatusOf,
  linkByFor,
  linkReason,
  linkSourceInfo,
  needsVideoFallback,
  parseRateLimitError,
  previewStartSeconds,
  prioritizeCandidates,
  shouldPreferVideos,
  songCandidatesFrom,
  songThumbnails,
  youtubeWatchUrl,
  type LibraryLookup,
} from "./matchReview.ts";

function track(id: string, title: string, albumId: string | null = null): Track {
  return {
    id: TrackId.parse(`yt:${id}`),
    title,
    artists: [{ name: "Artist", channelId: null }],
    album: albumId ? "Album" : null,
    albumId,
    durationMs: 200_000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  };
}

function lookup(overrides: Partial<LibraryLookup> = {}): LibraryLookup {
  return {
    signedIn: true,
    likedIds: new Set(),
    libraryIds: new Set(),
    savedAlbumIds: new Set(),
    ratingOf: () => "none",
    ...overrides,
  };
}

describe("libraryStatusOf and prioritizeCandidates", () => {
  it("classifies liked, library (track or album), and neither", () => {
    const a = track("AAAAAAAAAAA", "A");
    const b = track("BBBBBBBBBBB", "B");
    const c = track("CCCCCCCCCCC", "C", "MPREb_saved");
    const d = track("DDDDDDDDDDD", "D");
    const ctx = lookup({
      likedIds: new Set([a.id]),
      libraryIds: new Set([b.id]),
      savedAlbumIds: new Set(["MPREb_saved"]),
    });

    expect(libraryStatusOf(a, ctx)).toBe("liked");
    expect(libraryStatusOf(b, ctx)).toBe("library");
    expect(libraryStatusOf(c, ctx)).toBe("library");
    expect(libraryStatusOf(d, ctx)).toBe("none");
  });

  it("respects live rating overrides and returns null when signed out", () => {
    const a = track("AAAAAAAAAAA", "A");
    const b = track("BBBBBBBBBBB", "B");
    const ctx = lookup({
      likedIds: new Set([a.id]),
      ratingOf: (vid) =>
        vid === "AAAAAAAAAAA" ? "dislike" : vid === "BBBBBBBBBBB" ? "like" : "none",
    });
    expect(libraryStatusOf(a, ctx)).toBe("none");
    expect(libraryStatusOf(b, ctx)).toBe("liked");
    expect(libraryStatusOf(b, lookup({ signedIn: false }))).toBeNull();
  });

  it("stable-sorts liked first, then library, then neither", () => {
    const none1 = track("11111111111", "None 1");
    const lib1 = track("22222222222", "Lib 1");
    const liked1 = track("33333333333", "Liked 1");
    const none2 = track("44444444444", "None 2");
    const liked2 = track("55555555555", "Liked 2");
    const lib2 = track("66666666666", "Lib 2", "MPREb_1");

    const sorted = prioritizeCandidates(
      [none1, lib1, liked1, none2, liked2, lib2],
      lookup({
        likedIds: new Set([liked1.id, liked2.id]),
        libraryIds: new Set([lib1.id]),
        savedAlbumIds: new Set(["MPREb_1"]),
      }),
    );

    expect(sorted.map((t) => t.title)).toEqual([
      "Liked 1",
      "Liked 2",
      "Lib 1",
      "Lib 2",
      "None 1",
      "None 2",
    ]);
  });

  it("does not let unrelated liked filler jump above a relevant search result", () => {
    const relevant: Track = {
      ...track("11111111111", "What do you want from me?"),
      artists: [{ name: "Bad Omens", channelId: null }],
    };
    const fillerLiked: Track = {
      ...track("22222222222", "Gethsemane"),
      artists: [{ name: "Sleep Token", channelId: null }],
    };
    const relevantLiked: Track = {
      ...track("33333333333", "What Do You Want From Me?"),
      artists: [{ name: "Bad Omens", channelId: null }],
    };

    const sorted = prioritizeCandidates(
      [relevant, fillerLiked, relevantLiked],
      lookup({ likedIds: new Set([fillerLiked.id, relevantLiked.id]) }),
      "Bad Omens - What do you want from me?",
    );

    expect(sorted.map((t) => t.id)).toEqual([relevantLiked.id, relevant.id, fillerLiked.id]);
  });
});

describe("songCandidatesFrom", () => {
  it("keeps all deduplicated candidates beyond 6 and skips self and already seen ids", () => {
    const tracks = Array.from({ length: 12 }, (_, i) =>
      track(String(i).padStart(11, "A"), `Song ${i}`),
    );
    const results: SearchResults = {
      top: { item: { kind: "track", track: tracks[0]! }, tracks: [] },
      shelves: [{ kind: "tracks", filter: "songs", tracks }],
      filters: [],
    };
    const { candidates, selfMatch } = songCandidatesFrom(
      results,
      tracks[0]!.id,
      new Set([tracks[1]!.id]),
    );
    expect(selfMatch?.id).toBe(tracks[0]!.id);
    expect(candidates).toHaveLength(10);
    expect(candidates[0]!.id).toBe(tracks[2]!.id);
  });
});

describe("helpers", () => {
  it("avoids prepending channel name when title already has artist - title or ARTIST-title", () => {
    expect(
      defaultSearchQuery({
        id: "yt:AAAAAAAAAAA",
        title: "Sleep Token - Hypnosis (Official Video)",
        artists: [{ name: "Spinefarm Records", channelId: null }],
        album: null,
        albumId: null,
        durationMs: null,
        cover: null,
      }),
    ).toBe("Sleep Token - Hypnosis");
    expect(
      defaultSearchQuery({
        id: "yt:OV8PwNb126A",
        title: "SAINT SLUMBER-it's okay to be afraid",
        artists: [{ name: "VanillaSun", channelId: null }],
        album: null,
        albumId: null,
        durationMs: null,
        cover: null,
      }),
    ).toBe("SAINT SLUMBER - it's okay to be afraid");
    expect(
      defaultSearchQuery({
        id: "yt:tnIyL3jpqiA",
        title: "Sleep Token - Ascencionism - Lyric Video",
        artists: [{ name: "Opokalipsa", channelId: null }],
        album: null,
        albumId: null,
        durationMs: null,
        cover: null,
      }),
    ).toBe("Sleep Token - Ascencionism");
  });

  it("picks sensible preview start offsets and YouTube watch URLs", () => {
    expect(previewStartSeconds(30)).toBe(0);
    expect(previewStartSeconds(100)).toBe(25);
    expect(previewStartSeconds(240)).toBe(30);
    expect(youtubeWatchUrl("yt:qeanPbJcCHQ")).toBe("https://music.youtube.com/watch?v=qeanPbJcCHQ");
    expect(youtubeWatchUrl("local:abc")).toBeNull();
    expect(
      songThumbnails({
        id: "yt:qeanPbJcCHQ",
        title: "Ritual",
        artists: [],
        album: null,
        albumId: null,
        durationMs: null,
        cover: null,
      }),
    ).toEqual([
      { url: "https://i.ytimg.com/vi/qeanPbJcCHQ/mqdefault.jpg", width: 320, height: 180 },
    ]);
    expect(
      songThumbnails({
        id: "local:abc",
        title: "Local",
        artists: [],
        album: null,
        albumId: null,
        durationMs: null,
        cover: null,
      }),
    ).toEqual([]);
  });

  it("explains multi-release, video, and local links clearly", () => {
    const baseSong = (id: string, album: string | null = null) => ({
      id,
      title: "Ritual",
      artists: [{ name: "The Devil Wears Prada", channelId: null }],
      album,
      albumId: null,
      durationMs: null,
      cover: null,
    });
    const group: LinkedGroup = {
      target: baseSong("yt:qeanPbJcCHQ", "Flowers"),
      targetKind: "song",
      targetListens: 55,
      totalListens: 91,
      versions: [
        {
          song: baseSong("yt:BNkk0l4iofU", "Ritual"),
          kind: "song",
          by: "rule",
          listens: 27,
          listenedMs: 0,
        },
        { song: baseSong("yt:F3-CDyBx-8c"), kind: "video", by: "user", listens: 7, listenedMs: 0 },
        { song: baseSong("local:1"), kind: "local", by: "rule", listens: 2, listenedMs: 0 },
      ],
    };

    expect(groupBreakdown(group)).toBe("+1 other release, 1 video, 1 local file");
    expect(linkReason(group, group.versions[0]!).label).toBe("Another release");
    expect(linkReason(group, group.versions[0]!).detail).toContain("(Ritual)");
    expect(linkReason(group, group.versions[1]!).label).toBe("Music video");
    expect(linkReason(group, group.versions[2]!).label).toBe("Local copy");
    expect(linkSourceInfo("youtube").label).toBe("YouTube");
  });

  it("prefers songs over videos on ties, and falls back to videos when songs miss", () => {
    const pick = (
      reason: MatchReason,
      choiceId: string | null,
      confidence: number,
    ): MatcherPick => ({
      choiceId,
      choiceIndex: choiceId ? 0 : null,
      reason,
      confidence,
      noneScore: 1 - confidence,
      scores: [],
      elapsedMs: 1,
    });
    const self = track("TuQvU1diN9c", "Shelter Me");

    // Deterministic song match stops immediately without calling Videos.
    expect(needsVideoFallback(pick("rule", "yt:a", 1), null)).toBe(false);
    expect(needsVideoFallback(pick("model", "yt:a", 0.85), null)).toBe(false);
    expect(needsVideoFallback(pick("none", null, 0.9), null)).toBe(true);

    // Song miss + Videos selfMatch switches to Videos when Songs has no plausible hit...
    expect(shouldPreferVideos(pick("none", null, 0.9), null, null, self, false)).toBe(true);
    // ...but stays on Songs when Songs already has a plausible candidate (liked or >= 45%).
    expect(shouldPreferVideos(pick("none", null, 0.37), null, null, self, true)).toBe(false);
    // Song model pick at 0.72 beats a Videos model pick at 0.78 (song wins close calls).
    expect(
      shouldPreferVideos(pick("model", "yt:s", 0.72), null, pick("model", "yt:v", 0.78), null),
    ).toBe(false);
    // Videos deterministic rule beats a borderline 0.70 song model guess.
    expect(
      shouldPreferVideos(pick("model", "yt:s", 0.7), null, pick("rule", "yt:v", 1), null),
    ).toBe(true);
  });

  it("detects rate limits and parses retry-after hints", () => {
    const plain = parseRateLimitError(new Error("HTTP 429 Too Many Requests"));
    expect(plain.isRateLimit).toBe(true);
    expect(plain.retryAfterMs).toBeNull();
    expect(plain.message).toContain("Try again later");

    const withRetry = parseRateLimitError(new Error("429 Too Many Requests (Retry-After: 180)"));
    expect(withRetry.isRateLimit).toBe(true);
    expect(withRetry.retryAfterMs).toBe(180_000);
    expect(withRetry.message).toContain("3 minutes");

    // As youtubei.js words them, with no hint of when to try again.
    for (const status of [429, 403]) {
      const url = "https://music.youtube.com/youtubei/v1/search?prettyPrint=false&alt=json";
      const real = parseRateLimitError(
        new Error(`Request to ${url} failed with status code ${status}`),
      );
      expect(real.isRateLimit).toBe(true);
      expect(real.retryAfterMs).toBeNull();
      expect(real.message).toBe("YouTube rate limit reached. Try again later.");
    }
    expect(
      parseRateLimitError(new Error("Request to x failed with status code 500")).isRateLimit,
    ).toBe(false);

    const normal = parseRateLimitError(new Error("Network timeout"));
    expect(normal.isRateLimit).toBe(false);
    expect(normal.message).toBe("Network timeout");
  });

  it("puts a link down to the model only for the model's own suggestion", () => {
    const pick = (reason: MatchReason): MatcherPick => ({
      choiceId: "yt:a",
      choiceIndex: 0,
      reason,
      confidence: 0.9,
      noneScore: 0.1,
      scores: [0.9],
      elapsedMs: 1,
    });
    expect(linkByFor(pick("model"), "yt:a")).toBe("model");
    expect(linkByFor(pick("model"), "yt:b")).toBe("user");
    expect(linkByFor(pick("rule"), "yt:a")).toBe("user");
    expect(linkByFor(null, "yt:a")).toBe("user");
  });
});
