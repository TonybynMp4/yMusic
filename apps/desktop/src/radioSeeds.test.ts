import { describe, expect, it } from "vitest";
import type { BrowseCard, SearchResults, Track, TrackId } from "@ymusic/core";

import {
  repeatedArtists,
  seedKey,
  seedsFrom,
  unnamedArtist,
  type RadioSeed,
} from "./radioSeeds.ts";

const artist = (id: string): BrowseCard => ({
  kind: "artist",
  id,
  title: id,
  subtitle: null,
  thumbnails: [],
});

const track = (id: string): Track => ({
  id: id as TrackId,
  title: id,
  artists: [],
  album: null,
  albumId: null,
  durationMs: null,
  thumbnails: [],
  isExplicit: false,
  year: null,
  availability: "available",
});

const picked = (channelId: string): RadioSeed => ({
  kind: "artist",
  channelId,
  name: channelId,
  thumbnails: [],
});

describe("repeatedArtists", () => {
  it("drops the later of two seeds for the same artist", () => {
    const known = unnamedArtist("/m/1");
    const same = picked("UC1");
    expect(repeatedArtists([known, same, picked("UC2")], ["/m/1", "/m/1", "/m/2"])).toEqual(
      new Set([seedKey(same)]),
    );
  });

  it("keeps artists still being looked up or without an id", () => {
    const artists = [picked("UC1"), picked("UC2"), picked("UC3"), picked("UC4")];
    expect(repeatedArtists(artists, [undefined, undefined, null, null])).toEqual(new Set());
  });
});

describe("seedsFrom", () => {
  it("lists artists first, the top result leading, each once", () => {
    const results: SearchResults = {
      filters: [],
      top: { item: { kind: "card", card: artist("UCtop") }, tracks: [] },
      shelves: [
        { kind: "tracks", filter: "songs", tracks: [track("yt:aaaaaaaaaaa")] },
        { kind: "tracks", filter: "videos", tracks: [track("yt:bbbbbbbbbbb")] },
        {
          kind: "cards",
          filter: "artists",

          cards: [artist("UC2"), artist("UCtop")],
        },
      ],
    };
    expect(seedsFrom(results).map(seedKey)).toEqual([
      "artist:UCtop",
      "artist:UC2",
      "song:aaaaaaaaaaa",
    ]);
  });
});
