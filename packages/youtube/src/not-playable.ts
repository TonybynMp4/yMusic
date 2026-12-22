/**
 * YouTube's refusal to serve a song, and how it crosses the worker's port.
 *
 * Kept free of youtubei.js, so `host.ts` can offer it to the main thread.
 */

import { transferHandlers } from "comlink";

/** Raised when YouTube will not serve the track, with its own words for why. */
export class NotPlayableError extends Error {
  constructor(
    readonly status: string,
    reason: string | null,
  ) {
    super(reason ? `${status}: ${reason}` : status);
    this.name = "NotPlayableError";
  }
}

/**
 * Whether `error` is a `NotPlayableError`, here or from the worker. By name,
 * not class: one that crossed the port is a plain `Error` with its fields.
 */
export function isNotPlayable(error: unknown): error is NotPlayableError {
  return error instanceof Error && error.name === "NotPlayableError" && "status" in error;
}

/** YouTube's "this video does not exist": no client will do better. */
export function isGone(error: unknown): boolean {
  return isNotPlayable(error) && error.status === "ERROR";
}

/**
 * YouTube's refusal of a song only Premium members may play: status
 * `UNPLAYABLE`, reason "This video is only available to Music Premium members".
 */
export function needsPremium(error: unknown): boolean {
  return (
    isNotPlayable(error) && error.status === "UNPLAYABLE" && /Music Premium/.test(error.message)
  );
}

/**
 * Sends a `NotPlayableError`'s status along when one is thrown across a port.
 * Comlink sends an error's name, message and stack only, but its receiving end
 * keeps every field it is given, so this is all the sending end needs.
 */
export function sendPlayabilityStatus(): void {
  const thrown = transferHandlers.get("throw");
  if (!thrown) throw new Error("comlink has no handler for thrown values");
  transferHandlers.set("throw", {
    ...thrown,
    serialize(value) {
      const [sent, transfer] = thrown.serialize(value);
      const error = (value as { value: unknown }).value;
      if (isNotPlayable(error)) {
        // Comlink builds this object for each error, so it can be added to.
        Object.assign((sent as { value: object }).value, { status: error.status });
      }
      return [sent, transfer];
    },
  });
}
