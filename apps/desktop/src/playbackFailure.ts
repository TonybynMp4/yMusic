import type { TrackId } from "@ymusic/core";
import { MissingTrackError } from "@ymusic/ipc";
import { isGone, needsPremium } from "@ymusic/youtube/host";

import { errorMessage } from "./errors.ts";

/**
 * What kind of failure stopped a song, which decides its copy and whether
 * trying again can help.
 *
 * - `missing`: a local file that is no longer on disk, or no longer in the library.
 * - `unavailable`: YouTube says the video is gone (status `ERROR`), the one
 *   answer the engine stops on without trying another player client.
 * - `premium`: YouTube plays the song only for Premium members
 *   (`UNPLAYABLE`, "only available to Music Premium members").
 * - `offline`: a request never reached YouTube.
 * - `failed`: anything else, such as a stream mpv refused or no client serving it.
 */
export type FailureKind = "missing" | "unavailable" | "premium" | "offline" | "failed";

export interface PlaybackFailure {
  trackId: TrackId;
  kind: FailureKind;
  /** Whether moving on would land on another song. */
  canSkip: boolean;
}

/**
 * Reads the kind of failure from what was thrown. A request that never left is
 * known by its text only: Rust's network errors arrive as plain strings, and
 * the engine wraps them on the way.
 */
export function classifyFailure(error: unknown, online = true): FailureKind {
  if (error instanceof MissingTrackError) return "missing";
  if (isGone(error)) return "unavailable";
  if (needsPremium(error)) return "premium";
  if (
    !online ||
    /error sending request|failed to fetch|fetch failed|dns error|failed to lookup address|network is unreachable/i.test(
      errorMessage(error),
    )
  ) {
    return "offline";
  }
  return "failed";
}

/** Whether a failure is for good, so the queue moves on instead of offering Retry. */
function isForGood(kind: FailureKind): boolean {
  return kind === "missing" || kind === "unavailable" || kind === "premium";
}

/**
 * The snackbar's one action. A failure trying again can fix gets Retry and
 * the song stays: a lost connection should not run through the queue. One
 * for good gets Skip, and the queue moves on by itself when the snackbar
 * goes, unless there is nowhere to move on to.
 */
export function failureAction(
  failure: Pick<PlaybackFailure, "kind" | "canSkip">,
): "retry" | "skip" | null {
  if (!isForGood(failure.kind)) return "retry";
  return failure.canSkip ? "skip" : null;
}

/**
 * A Premium-only song is skipped at once, as YouTube Music never plays it for
 * this account: there is nothing to decide, so nothing to wait for.
 */
export function skipsAtOnce(failure: Pick<PlaybackFailure, "kind" | "canSkip">): boolean {
  return failure.kind === "premium" && failure.canSkip;
}

/**
 * The snackbar's copy for a failure. Plain, with the raw error left to the
 * log. `skipped` when the queue already moved on from it.
 */
export function failureMessage(kind: FailureKind, title: string, skipped = false): string {
  switch (kind) {
    case "missing":
      return `Couldn't find the file for ${title}`;
    case "unavailable":
      return `${title} isn't available on YouTube Music`;
    case "premium":
      return skipped
        ? `Skipped ${title}, which needs YouTube Music Premium`
        : `${title} needs YouTube Music Premium`;
    case "offline":
      return `Couldn't play ${title}. Check your connection`;
    case "failed":
      return `Couldn't play ${title}`;
  }
}

/** A transport failure that has no user-visible consequence beyond not happening. */
export function logPlaybackFailure(error: unknown): void {
  console.error("playback command failed", error);
}
