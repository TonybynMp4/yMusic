import { Pin } from "@ymusic/core";
import type { Innertube } from "youtubei.js";

import { callMusic } from "./innertube.ts";

/**
 * Pinning to Home's "Listen again", which YouTube keeps for the account.
 *
 * There is no endpoint that takes an id. Every item's menu carries a toggle
 * with two feedback tokens of its own, one that pins it and one that unpins
 * it, and sending a token back does it. The toggle's icon says which way round
 * they are: a pinned item's comes with "unpin" as its default.
 */

/** youtubei.js's `Menu`, read structurally like the rest of a row. */
export interface RawMenu {
  items?: readonly unknown[] | null;
}

interface RawToggle {
  type?: unknown;
  icon_type?: unknown;
  default_endpoint?: RawFeedback | null;
  toggled_endpoint?: RawFeedback | null;
}

interface RawFeedback {
  payload?: { feedbackToken?: unknown } | null;
}

/** The toggle's icon when pressing it pins, and when it unpins. */
const PIN_ICON = "KEEP";
const UNPIN_ICON = "KEEP_OFF";

/** Undefined when YouTube offers no pinning for the item, as when signed out. */
export function pinOf(menu: RawMenu | null | undefined): Pin | undefined {
  for (const item of menu?.items ?? []) {
    const toggle = item as RawToggle | null;
    if (toggle?.type !== "ToggleMenuServiceItem") continue;
    const pinned = toggle.icon_type === UNPIN_ICON;
    if (!pinned && toggle.icon_type !== PIN_ICON) continue;
    const now = toggle.default_endpoint?.payload?.feedbackToken;
    const after = toggle.toggled_endpoint?.payload?.feedbackToken;
    const pin = Pin.safeParse({
      pinned,
      pinToken: pinned ? after : now,
      unpinToken: pinned ? now : after,
    });
    return pin.success ? pin.data : undefined;
  }
  return undefined;
}

/** Pins or unpins an item, by whichever of its tokens is sent. */
export async function sendPin(youtube: Innertube, token: string): Promise<void> {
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
