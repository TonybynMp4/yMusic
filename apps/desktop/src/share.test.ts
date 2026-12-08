import type { VideoId } from "@ymusic/core";
import { describe, expect, it } from "vitest";

import { shareFailure, shareUrl, type Shared } from "./share.ts";

describe("shareUrl", () => {
  it.each<[string, Shared, string | null]>([
    [
      "a song",
      { kind: "song", videoId: "dQw4w9WgXcQ" as VideoId },
      "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    ["an album", { kind: "album", id: "MPREb_abc" }, "https://music.youtube.com/browse/MPREb_abc"],
    ["an artist", { kind: "artist", id: "UCabc" }, "https://music.youtube.com/channel/UCabc"],
    [
      "a playlist",
      { kind: "playlist", id: "PLabc" },
      "https://music.youtube.com/playlist?list=PLabc",
    ],
    ["Liked Music", { kind: "playlist", id: "LM" }, null],
  ])("links %s", (_, shared, url) => {
    expect(shareUrl(shared)).toBe(url);
  });
});

describe("shareFailure", () => {
  it.each<[string, unknown, boolean, ReturnType<typeof shareFailure>]>([
    ["Linux", "This feature is not supported on this platform", true, "dialog"],
    ["the browser in development", new TypeError("no __TAURI_INTERNALS__"), false, "dialog"],
    ["closing the sheet on Windows", "Windows API error: Share cancelled", true, "cancelled"],
    ["another Windows error", "Windows API error: access denied", true, "failed"],
    ["a missing window", "Window not found", true, "failed"],
  ])("on %s", (_, error, inTauri, outcome) => {
    expect(shareFailure(error, inTauri)).toBe(outcome);
  });
});
