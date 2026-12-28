import { useCallback, useState } from "react";
import type { InfiniteData } from "@tanstack/react-query";
import type { HomePage, Pin, TrackOrCard } from "@ymusic/core";

import { engine } from "./engine.ts";
import { queryClient } from "./query.ts";

/** What tells one pinned thing from another, whatever list it is shown in. */
function keyOf(item: TrackOrCard): string {
  return item.kind === "track" ? item.track.id : `${item.card.kind}:${item.card.id}`;
}

function pinIn(item: TrackOrCard): Pin | undefined {
  return item.kind === "track" ? item.track.pin : item.card.pin;
}

export interface Pins {
  /** Null when it cannot be pinned: YouTube did not offer it, or signed out. */
  pinned: (item: TrackOrCard) => boolean | null;
  /** Rejects when YouTube refuses, with nothing changed. */
  setPinned: (item: TrackOrCard, pinned: boolean) => Promise<void>;
}

/**
 * Pins to Home's "Listen again" for `account` (null signed out). YouTube says
 * with each item whether it is pinned, and the same song or album can be in
 * any number of lists already loaded, so what is changed here is kept apart
 * and wins over what those say. Another account starts with nothing changed.
 */
export function usePins(account: string | null): Pins & { forget: () => void } {
  const [state, setState] = useState(() => ({ account, changed: NOTHING }));
  if (state.account !== account) setState({ account, changed: NOTHING });
  const { changed } = state;

  const pinned = useCallback(
    (item: TrackOrCard) => {
      const pin = pinIn(item);
      if (account === null || !pin) return null;
      return changed.get(keyOf(item)) ?? pin.pinned;
    },
    [account, changed],
  );

  const setPinned = useCallback(
    async (item: TrackOrCard, to: boolean) => {
      const pin = pinIn(item);
      if (account === null || !pin) throw new Error("YouTube does not offer to pin this");
      await engine.pin(to ? pin.pinToken : pin.unpinToken);
      setState((now) =>
        now.account === account
          ? { account, changed: new Map(now.changed).set(keyOf(item), to) }
          : now,
      );
      showOnHome(account, item, to);
    },
    [account],
  );

  /** For Refresh, which asks YouTube again: a pin may have changed on another device. */
  const forget = useCallback(() => setState((now) => ({ ...now, changed: NOTHING })), []);

  return { pinned, setPinned, forget };
}

const NOTHING: ReadonlyMap<string, boolean> = new Map();

/** The shelf that holds the pins, in English as the app asks YouTube for. */
const LISTEN_AGAIN = "Listen again";

/**
 * Puts something just pinned first in Listen again, where YouTube puts it, and
 * has Home fetched when it next opens. It is not fetched at once: YouTube
 * makes up a new Home each time, and the page would change under the pointer.
 * Something unpinned stays until then, as it may well have been played lately.
 */
function showOnHome(account: string, item: TrackOrCard, pinned: boolean): void {
  if (pinned) {
    queryClient.setQueryData<InfiniteData<HomePage, string | null>>(
      ["home", account, null],
      (home) =>
        home && {
          ...home,
          pages: home.pages.map((page) => ({
            ...page,
            shelves: page.shelves.map((shelf) =>
              shelf.title === LISTEN_AGAIN
                ? {
                    ...shelf,
                    items: [item, ...shelf.items.filter((i) => keyOf(i) !== keyOf(item))],
                  }
                : shelf,
            ),
          })),
        },
    );
  }
  void queryClient.invalidateQueries({ queryKey: ["home", account], refetchType: "none" });
}
