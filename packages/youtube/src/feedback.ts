import type { Innertube } from "youtubei.js";

import { callMusic } from "./innertube.ts";

/**
 * Sends back a token YouTube put on a button, which does what the button does:
 * pin an item, or remove a search from the history. Throws when YouTube does
 * not act on it.
 */
export async function sendFeedback(youtube: Innertube, token: string): Promise<void> {
  const response = await callMusic(youtube, "/feedback", { feedbackTokens: [token] });
  if (!accepted(response.data)) throw new Error("YouTube did not accept the change");
}

/**
 * Whether YouTube took the feedback. It answers 200 either way, with
 * `isProcessed` false for a token it would not act on. Exported for tests.
 */
export function accepted(data: unknown): boolean {
  const { feedbackResponses } = (data ?? {}) as {
    feedbackResponses?: readonly { isProcessed?: unknown }[];
  };
  return feedbackResponses?.every((answer) => answer.isProcessed !== false) ?? true;
}
