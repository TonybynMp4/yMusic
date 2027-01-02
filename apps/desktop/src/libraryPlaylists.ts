import type { BrowseCard } from "@ymusic/core";

export const LIKED_MUSIC = "LM";

/**
 * My Supermix, YouTube Music's endless mix of everything the account plays.
 * The id is taken to be the same for every account, with the session deciding
 * whose mix it is. See `docs/radio.md`.
 */
export const SUPERMIX = "RDTMAK5uy_kset8DisdE7LSD4TNjEVvrKRTmG7a56sY";

/**
 * Overlay entries kept with the account they were made under, so switching
 * accounts drops them.
 */
export interface Scoped<T> {
  account: string | null;
  items: readonly T[];
}

const NONE: readonly never[] = [];

export function unscoped<T>(): Scoped<T> {
  return { account: null, items: NONE };
}

/** The entries for `account`, or none when they belong to another. */
export function itemsFor<T>(scope: Scoped<T>, account: string | null): readonly T[] {
  return scope.account === account ? scope.items : NONE;
}

/** Puts a new playlist first among the pending ones, once. */
export function addPending(
  pending: Scoped<BrowseCard>,
  account: string | null,
  card: BrowseCard,
): Scoped<BrowseCard> {
  const others = itemsFor(pending, account).filter((c) => c.id !== card.id);
  return { account, items: [card, ...others] };
}

/** Records a deleted playlist, so the list hides it. */
export function addGone(gone: Scoped<string>, account: string | null, id: string): Scoped<string> {
  return { account, items: [id, ...itemsFor(gone, account)] };
}

/** Drops a playlist from the pending ones, whichever account they belong to. */
export function dropPending(pending: Scoped<BrowseCard>, id: string): Scoped<BrowseCard> {
  return { account: pending.account, items: pending.items.filter((card) => card.id !== id) };
}

/**
 * Takes out the pending playlists the fetched list has. Once the list has one
 * it stops being pending, so removing it elsewhere later does not bring the
 * placeholder back. Returns `pending` itself when nothing changes.
 */
export function prunePending(
  pending: Scoped<BrowseCard>,
  account: string | null,
  listed: readonly BrowseCard[],
): Scoped<BrowseCard> {
  if (pending.account !== account) return pending;
  const missing = pending.items.filter((card) => !listed.some((p) => p.id === card.id));
  return missing.length < pending.items.length ? { account, items: missing } : pending;
}

/**
 * The list to show: the fetched one without the `gone` playlists, and the
 * `pending` ones where YouTube Music puts new playlists, first after Liked
 * Music. `pending` is already pruned, so the fetched list has none of them.
 */
export function mergePlaylists(
  listed: readonly BrowseCard[],
  pending: readonly BrowseCard[],
  gone: readonly string[],
): BrowseCard[] {
  const kept = listed.filter((p) => !gone.includes(p.id));
  if (pending.length === 0) return kept;
  const liked = kept.filter((p) => p.id === LIKED_MUSIC);
  const rest = kept.filter((p) => p.id !== LIKED_MUSIC);
  return [...liked, ...pending, ...rest];
}

/**
 * The cards of the sidebar: Liked Music and the Supermix, then what is pinned,
 * then the other playlists. A pinned one is listed once, where the pins are,
 * and keeps the library's name and cover, which are fresher than the pin's.
 */
export function sidebarCards(
  playlists: readonly BrowseCard[],
  supermix: BrowseCard | null,
  pinned: readonly BrowseCard[],
): { first: BrowseCard[]; pinned: BrowseCard[]; rest: BrowseCard[] } {
  const isPlaylist = (id: string) => (card: BrowseCard) =>
    card.kind === "playlist" && card.id === id;
  // Its pin comes from Home: the library doesn't say what is pinned.
  const withPin = (card: BrowseCard) => {
    const pin = pinned.find(isPlaylist(card.id))?.pin;
    return pin ? { ...card, pin } : card;
  };
  const liked = playlists.filter(isPlaylist(LIKED_MUSIC));
  // A Supermix saved to the library is listed there too.
  const first = [...liked, ...(supermix ? [supermix] : [])].map(withPin);
  const isFirst = (card: BrowseCard) => first.some(isPlaylist(card.id)) && card.kind === "playlist";
  const pins = pinned.filter((card) => !isFirst(card));
  return {
    first,
    pinned: pins.map((card) => {
      const listed = card.kind === "playlist" && playlists.find(isPlaylist(card.id));
      return listed ? withPin(listed) : card;
    }),
    rest: playlists.filter((card) => !isFirst(card) && !pins.some(isPlaylist(card.id))),
  };
}
