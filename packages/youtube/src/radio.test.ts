import { describe, expect, it } from "vitest";
import type { VideoId } from "@ymusic/core";
import type { Innertube } from "youtubei.js";

import { getShuffle, radioFrom, shufflePageFrom } from "./radio.ts";

/** Stands in for youtubei.js's `Text`, which is read through `toString`. */
const text = (value: string) => ({ toString: () => value });

const row = (id: string, title: string) => ({
  type: "PlaylistPanelVideo",
  video_id: id,
  title: text(title),
  duration: { text: "2:30", seconds: 150 },
  album: { id: "MPREb_x", name: "An Album", year: "2019" },
  artists: [{ name: "Someone", channel_id: "UCx" }],
  thumbnail: [{ url: "https://i.ytimg.com/vi/x/sddefault.jpg", width: 640, height: 480 }],
});

describe("radioFrom", () => {
  it("lifts panel rows into tracks and leaves out the seed", () => {
    const tracks = radioFrom(
      { contents: [row("seed", "Seed"), row("one", "One"), row("two", "Two")] },
      "seed" as VideoId,
    );
    expect(tracks.map((t) => t.id)).toEqual(["yt:one", "yt:two"]);
    expect(tracks[0]!.title).toBe("One");
    expect(tracks[0]!.album).toBe("An Album");
    expect(tracks[0]!.durationMs).toBe(150_000);
    expect(tracks[0]!.year).toBe(2019);
  });

  it("unwraps wrapped rows and drops repeats", () => {
    const tracks = radioFrom(
      {
        contents: [
          { type: "PlaylistPanelVideoWrapper", primary: row("one", "One") },
          row("one", "One again"),
          { type: "AutomixPreviewVideo" },
        ],
      },
      "seed" as VideoId,
    );
    expect(tracks.map((t) => t.title)).toEqual(["One"]);
  });

  it("keeps the counterpart YouTube names on a wrapped row", () => {
    const tracks = radioFrom(
      {
        contents: [
          {
            type: "PlaylistPanelVideoWrapper",
            primary: row("song", "One"),
            counterpart: [row("video", "One (Official Video)")],
          },
          row("two", "Two"),
        ],
      },
      null,
    );
    expect(tracks.map((t) => [t.id, t.counterpart])).toEqual([
      ["yt:song", "yt:video"],
      ["yt:two", undefined],
    ]);
  });
});

describe("shufflePageFrom", () => {
  it("keeps every row, the first included, and the token for the next page", () => {
    const page = shufflePageFrom({
      contents: [row("one", "One"), row("two", "Two")],
      continuation: "token",
    });
    expect(page.tracks.map((t) => t.id)).toEqual(["yt:one", "yt:two"]);
    expect(page.more).toBe("token");
  });

  it("keeps a song the playlist holds twice", () => {
    const page = shufflePageFrom({ contents: [row("one", "One"), row("one", "One")] });
    expect(page.tracks.map((t) => t.id)).toEqual(["yt:one", "yt:one"]);
  });

  it("ends when the last page has no token", () => {
    expect(shufflePageFrom({ contents: [row("one", "One")], continuation: null }).more).toBeNull();
    expect(shufflePageFrom(undefined)).toEqual({ tracks: [], more: null });
  });
});

describe("getShuffle", () => {
  it("asks nothing for a mix, which has no fixed list to shuffle", async () => {
    const youtube = {} as Innertube;
    expect(await getShuffle(youtube, "RDAMVMdQw4w9WgXcQ")).toBeNull();
    expect(await getShuffle(youtube, "VLRDEMabc")).toBeNull();
  });
});
