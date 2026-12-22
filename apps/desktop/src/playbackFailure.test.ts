import { describe, expect, it } from "vitest";

import { MissingTrackError } from "@ymusic/ipc";
import { NotPlayableError } from "@ymusic/youtube";

import { classifyFailure, failureAction, failureMessage, skipsAtOnce } from "./playbackFailure.ts";

describe("classifyFailure", () => {
  it("reads a local file gone from disk or from the library as missing", () => {
    expect(classifyFailure(new MissingTrackError("the file is no longer on disk"))).toBe("missing");
    expect(classifyFailure(new Error("database is locked"))).toBe("failed");
  });

  it("reads YouTube's ERROR status as unavailable, and no other status", () => {
    const reason = "This video has been removed by the uploader";
    expect(classifyFailure(new NotPlayableError("ERROR", reason))).toBe("unavailable");
    expect(classifyFailure(new NotPlayableError("ERROR", null))).toBe("unavailable");
    expect(classifyFailure(new NotPlayableError("LOGIN_REQUIRED", "Sign in"))).toBe("failed");
    expect(classifyFailure(new Error(`ERROR: ${reason}`))).toBe("failed");
  });

  it("reads YouTube's Premium-only refusal as premium", () => {
    const reason = "This video is only available to Music Premium members";
    expect(classifyFailure(new NotPlayableError("UNPLAYABLE", reason))).toBe("premium");
    expect(classifyFailure(new NotPlayableError("UNPLAYABLE", "The page needs to reload."))).toBe(
      "failed",
    );
  });

  it("reads a request that never reached YouTube as offline", () => {
    expect(
      classifyFailure(
        new Error(
          "could not resolve a stream: error sending request for url (https://music.youtube.com/youtubei/v1/player): client error (Connect)",
        ),
      ),
    ).toBe("offline");
    expect(classifyFailure("Failed to fetch")).toBe("offline");
  });

  it("calls anything while the system says it is offline offline", () => {
    expect(classifyFailure("playback failed: the stream may have expired", false)).toBe("offline");
  });

  it("leaves a refused stream as a plain failure", () => {
    expect(
      classifyFailure(
        "playback failed: the stream may have expired or been rejected (loading failed)",
      ),
    ).toBe("failed");
  });
});

describe("failureAction", () => {
  it("offers Retry when trying again can help, skipping or not", () => {
    expect(failureAction({ kind: "offline", canSkip: true })).toBe("retry");
    expect(failureAction({ kind: "failed", canSkip: false })).toBe("retry");
  });

  it("offers Skip for a failure for good, when there is a song to move on to", () => {
    expect(failureAction({ kind: "missing", canSkip: true })).toBe("skip");
    expect(failureAction({ kind: "premium", canSkip: true })).toBe("skip");
    expect(failureAction({ kind: "unavailable", canSkip: false })).toBeNull();
  });
});

describe("skipsAtOnce", () => {
  it("moves straight past a Premium-only song, when there is one to move on to", () => {
    expect(skipsAtOnce({ kind: "premium", canSkip: true })).toBe(true);
    expect(skipsAtOnce({ kind: "premium", canSkip: false })).toBe(false);
    expect(skipsAtOnce({ kind: "unavailable", canSkip: true })).toBe(false);
  });

  it("says the song was skipped, and why", () => {
    expect(failureMessage("premium", "Like a Rolling Stone", true)).toBe(
      "Skipped Like a Rolling Stone, which needs YouTube Music Premium",
    );
  });
});
