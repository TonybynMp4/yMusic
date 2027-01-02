import { useCallback, useMemo, useState } from "react";
import type { BrowseCard, Pin, TrackOrCard } from "@ymusic/core";

import { engine } from "./engine.ts";
import { homeChanged, useLoadedHome, type AskedPage } from "./useHome.ts";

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

export interface PinLists {
  /** What is pinned and opens a page, for the sidebar. The latest pinned here first. */
  cards: readonly BrowseCard[];
  /** What was pinned here since YouTube last sent Home, which it doesn't have yet. */
  added: readonly TrackOrCard[];
  /** Takes a deleted playlist off the lists. */
  deleted: (playlistId: string) => void;
}

/** A pin changed in this run. */
interface Change {
  /** Null for a playlist that is gone. */
  item: TrackOrCard | null;
  pinned: boolean;
  /** When YouTube took it. An answer asked for before then may not have it. */
  at: number;
}

/**
 * The account's pins (null signed out). YouTube says with each item whether it
 * is pinned, and the same song or album can be in any number of lists already
 * loaded, so what is changed here is kept apart. The latest word on an item
 * wins: a change made here, or a Home asked for since. An item that has
 * neither goes by what its own list says. Another account starts with nothing
 * changed.
 */
export function usePins(account: string | null): Pins & PinLists {
  const [state, setState] = useState(() => ({ account, changed: NOTHING }));
  if (state.account !== account) setState({ account, changed: NOTHING });
  const { changed } = state;
  const pages = useLoadedHome(account);
  const home = useMemo(() => pinsIn(account === null ? [] : pages), [account, pages]);

  const current = useMemo(() => {
    const newest = new Map<string, Change>(home);
    for (const [key, change] of changed) {
      const listed = home.get(key);
      if (!listed || listed.at <= change.at) newest.set(key, change);
    }
    return newest;
  }, [home, changed]);

  const pinned = useCallback(
    (item: TrackOrCard) => {
      const pin = pinIn(item);
      if (account === null || !pin) return null;
      return current.get(keyOf(item))?.pinned ?? pin.pinned;
    },
    [account, current],
  );

  const change = useCallback(
    (key: string, item: TrackOrCard | null, to: boolean) => {
      setState((now) => {
        if (now.account !== account) return now;
        const next = new Map(now.changed);
        // Set again after deleting, so the latest is last.
        next.delete(key);
        next.set(key, { item, pinned: to, at: item ? Date.now() : Infinity });
        return { account, changed: next };
      });
    },
    [account],
  );

  const setPinned = useCallback(
    async (item: TrackOrCard, to: boolean) => {
      const pin = pinIn(item);
      if (account === null || !pin) throw new Error("YouTube does not offer to pin this");
      await engine.pin(to ? pin.pinToken : pin.unpinToken);
      change(keyOf(item), item, to);
      homeChanged();
    },
    [account, change],
  );

  const deleted = useCallback((id: string) => change(`playlist:${id}`, null, false), [change]);

  const { cards, added } = useMemo(() => {
    const here = [...changed]
      .filter(([key, own]) => own.pinned && current.get(key) === own)
      .flatMap(([, own]) => own.item ?? [])
      .toReversed();
    const mine = new Set(here.map(keyOf));
    const listed = [...current]
      .filter(([key, { pinned: on }]) => on && !mine.has(key))
      .flatMap(([, { item }]) => item ?? []);
    return {
      added: here,
      cards: [...here, ...listed].flatMap((item) => (item.kind === "card" ? [item.card] : [])),
    };
  }, [changed, current]);

  return { pinned, setPinned, cards, added, deleted };
}

const NOTHING: ReadonlyMap<string, Change> = new Map();

/** What Home says about pins, by item, in its order. */
function pinsIn(pages: readonly AskedPage[]): Map<string, Change> {
  const found = new Map<string, Change>();
  for (const page of pages) {
    for (const item of page.shelves.flatMap((shelf) => shelf.items)) {
      const pin = pinIn(item);
      const key = keyOf(item);
      if (pin && !found.has(key)) found.set(key, { item, pinned: pin.pinned, at: page.askedAt });
    }
  }
  return found;
}

/** The shelf that holds the pins, in English as the app asks YouTube for. */
const LISTEN_AGAIN = "Listen again";

/**
 * A shelf of Home with what was just pinned first, where YouTube puts it.
 * Something unpinned stays until Home is fetched, as it may well have been
 * played lately.
 */
export function withAdded(
  shelf: { title: string; items: readonly TrackOrCard[] },
  added: readonly TrackOrCard[],
): readonly TrackOrCard[] {
  if (shelf.title !== LISTEN_AGAIN || added.length === 0) return shelf.items;
  const keys = new Set(added.map(keyOf));
  return [...added, ...shelf.items.filter((item) => !keys.has(keyOf(item)))];
}
