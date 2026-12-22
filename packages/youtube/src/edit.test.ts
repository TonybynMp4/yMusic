import { describe, expect, it } from "vitest";
import type { Innertube } from "youtubei.js";

import {
  addActions,
  addedFrom,
  coverAction,
  coverOf,
  detailsActions,
  moveAction,
  removeActions,
  removeCoverAction,
  uploadCover,
} from "./edit.ts";

describe("detailsActions", () => {
  it("sends only what changed", () => {
    expect(detailsActions({ title: "Road trip" })).toEqual([
      { action: "ACTION_SET_PLAYLIST_NAME", playlistName: "Road trip" },
    ]);
    expect(detailsActions({})).toEqual([]);
  });

  it("sends an empty description, which clears it", () => {
    expect(detailsActions({ description: "", privacy: "UNLISTED" })).toEqual([
      { action: "ACTION_SET_PLAYLIST_DESCRIPTION", playlistDescription: "" },
      { action: "ACTION_SET_PLAYLIST_PRIVACY", playlistPrivacy: "UNLISTED" },
    ]);
  });
});

describe("addActions", () => {
  it("adds songs even when they are there already", () => {
    expect(addActions(["aaa"])).toEqual([
      { action: "ACTION_ADD_VIDEO", addedVideoId: "aaa", dedupeOption: "DEDUPE_OPTION_SKIP" },
    ]);
  });
});

describe("addedFrom", () => {
  // Cut down from what YouTube answered to two songs added to a test playlist.
  const added = (videoId: string, setVideoId?: string) => ({
    playlistEditVideoAddedResultData: { videoId, setVideoId },
  });
  const play = (entityKey: string, videoId: string) => ({
    entityKey,
    payload: { commandEntity: { command: { watchEndpoint: { videoId } } } },
  });
  const response = {
    status: "STATUS_SUCCEEDED",
    newHeader: {
      musicEditablePlaylistDetailHeaderRenderer: {
        header: {
          musicResponsiveHeaderRenderer: {
            secondSubtitle: {
              runs: [{ text: "7 tracks" }, { text: " • " }, { text: "28 minutes" }],
            },
            thumbnail: {
              musicThumbnailRenderer: {
                thumbnail: { thumbnails: [{ url: "https://i/cover", width: 60, height: 60 }] },
              },
            },
            buttons: [
              { buttonRenderer: {} },
              { musicPlayButtonRenderer: { onTapCommandEntityKey: "play" } },
            ],
          },
        },
      },
    },
    playlistEditResults: [added("aaa", "S1"), added("bbb", "S2")],
    frameworkUpdates: {
      entityBatchUpdate: { mutations: [play("shuffle", "zzz"), play("play", "first")] },
    },
  };

  it("reads the new rows, the song the playlist opens on, its count and its cover", () => {
    expect(addedFrom(response, 2)).toEqual({
      items: [
        { videoId: "aaa", itemId: "S1" },
        { videoId: "bbb", itemId: "S2" },
      ],
      first: "first",
      count: 7,
      thumbnails: [{ url: "https://i/cover", width: 60, height: 60 }],
    });
  });

  it("names no rows unless every one is there", () => {
    expect(addedFrom(response, 3).items).toEqual([]);
    expect(
      addedFrom({ ...response, playlistEditResults: [added("aaa", "S1"), added("bbb")] }, 2).items,
    ).toEqual([]);
  });

  it("reads an answer with none of it", () => {
    expect(addedFrom({ status: "STATUS_SUCCEEDED" }, 1)).toEqual({
      items: [],
      first: null,
      count: null,
      thumbnails: [],
    });
  });
});

describe("removeActions", () => {
  it("names each row by its id within the playlist", () => {
    expect(removeActions([{ videoId: "aaa", itemId: "S1" }])).toEqual([
      { action: "ACTION_REMOVE_VIDEO", setVideoId: "S1", removedVideoId: "aaa" },
    ]);
  });
});

describe("moveAction", () => {
  it("puts a row before another, or last without one", () => {
    expect(moveAction("S1", "S3")).toEqual({
      action: "ACTION_MOVE_VIDEO_BEFORE",
      setVideoId: "S1",
      movedSetVideoIdSuccessor: "S3",
    });
    expect(moveAction("S1", null)).toEqual({
      action: "ACTION_MOVE_VIDEO_BEFORE",
      setVideoId: "S1",
    });
  });
});

describe("uploadCover", () => {
  it("announces the size, then sends the bytes where it is told", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const youtube = {
      session: {
        http: {
          fetch: async (url: URL, init: RequestInit) => {
            calls.push({ url: url.toString(), init });
            return calls.length === 1
              ? new Response(null, {
                  headers: { "x-goog-upload-url": "https://up.example/1" },
                })
              : Response.json({ encryptedBlobId: "blob" });
          },
        },
      },
    } as unknown as Innertube;
    const image = new Uint8Array([1, 2, 3]);

    expect(await uploadCover(youtube, image)).toBe("blob");
    const [start, upload] = calls;
    expect(new Headers(start!.init.headers).get("x-goog-upload-command")).toBe("start");
    expect(new Headers(start!.init.headers).get("x-goog-upload-header-content-length")).toBe("3");
    expect(upload!.url).toBe("https://up.example/1");
    expect(new Headers(upload!.init.headers).get("x-goog-upload-command")).toBe("upload, finalize");
    expect(upload!.init.body).toBe(image);
  });
});

describe("coverAction", () => {
  it("names the uploaded image as the custom thumbnail", () => {
    expect(coverAction("blob")).toEqual({
      action: "ACTION_SET_CUSTOM_THUMBNAIL",
      addedCustomThumbnail: {
        imageKey: {
          type: "PLAYLIST_IMAGE_TYPE_CUSTOM_THUMBNAIL",
          name: "studio_square_thumbnail",
        },
        playlistScottyEncryptedBlobId: "blob",
      },
    });
  });
});

describe("removeCoverAction", () => {
  it("names the custom cover the way the web player does", () => {
    expect(removeCoverAction()).toEqual({
      action: "ACTION_REMOVE_CUSTOM_THUMBNAIL",
      deletedCustomThumbnail: {
        type: "PLAYLIST_IMAGE_TYPE_CUSTOM_THUMBNAIL",
        name: "studio_square_thumbnail",
      },
    });
  });
});

describe("coverOf", () => {
  it("reads the cover from the header the edit answers with", () => {
    const url = "https://i.ytimg.com/pl_c/PL1/studio_square_thumbnail.jpg";
    const response = {
      newHeader: {
        musicEditablePlaylistDetailHeaderRenderer: {
          header: {
            musicResponsiveHeaderRenderer: {
              thumbnail: {
                musicThumbnailRenderer: {
                  thumbnail: { thumbnails: [{ url, width: 60, height: 60 }] },
                },
              },
            },
          },
        },
      },
    };
    expect(coverOf(response)).toEqual([{ url, width: 60, height: 60 }]);
    expect(coverOf(undefined)).toEqual([]);
  });
});
