import { BrowseCard, type Track } from "@ymusic/core";
import { YTNodes, type Innertube } from "youtubei.js";

import { rowsAfter, listIn, type RawList, rowsOf } from "./lists.ts";
import { cardsOf, LIBRARY_ARTIST_PREFIX } from "./page.ts";
import { type PlaylistMore, MAX_PLAYLIST_PAGES, rowsFrom } from "./playlist.ts";

const LIBRARY_PLAYLISTS = "FEmusic_liked_playlists";

const LIBRARY_PAGES: Record<LibraryKind, string> = {
  playlists: LIBRARY_PLAYLISTS,
  albums: "FEmusic_liked_albums",
  artists: "FEmusic_library_corpus_track_artists",
};

const LIBRARY_SONGS = "FEmusic_liked_videos";

/**
 * The signed-in account's playlists, as YouTube Music's library lists them:
 * Liked Music (`LM`) first, then saved and created playlists. Read straight
 * from the browse page rather than through `music.getLibrary`, whose landing
 * page shows whatever tab YouTube last defaulted to.
 */
export async function getLibraryPlaylists(youtube: Innertube): Promise<BrowseCard[]> {
  return libraryFrom((await libraryItems(youtube, LIBRARY_PLAYLISTS)).items);
}

/** The library lists that YouTube Music sorts on the server. */
export type LibraryKind = "playlists" | "albums" | "artists";

/**
 * A library list in the order asked for. `sorts` are the orders YouTube
 * offers for it, in its own words and language; `sort` is the one applied.
 */
export interface LibraryCards {
  cards: BrowseCard[];
  sorts: string[];
  sort: string | null;
}

/**
 * The account's playlists, saved albums, or the artists of the songs in the
 * library, as YouTube Music's chips list them. Artist rows open a
 * library-only page (`MPLAUC…`), so their cards open the artist's own page
 * instead.
 */
export async function getLibraryCards(
  youtube: Innertube,
  kind: LibraryKind,
  sort?: string,
): Promise<LibraryCards> {
  const page = LIBRARY_PAGES[kind];
  const { items, sorts, sort: applied } = await libraryItems(youtube, page, sort);
  const cards =
    kind === "playlists"
      ? libraryFrom(items)
      : cardsOf(items, kind === "albums" ? "album" : "artist");
  return { cards, sorts, sort: applied };
}

/**
 * Every row of a library list, a page at a time: a grid of cards (playlists,
 * albums) or a shelf of rows (artists). Bounded, so a runaway continuation
 * cannot keep fetching forever.
 */
async function libraryItems(
  youtube: Innertube,
  page: string,
  sort?: string,
): Promise<{ items: unknown[]; sorts: string[]; sort: string | null }> {
  const first = await libraryFirst(youtube, page, sort);
  return { items: await rowsAfter(youtube, first.list), sorts: first.sorts, sort: first.sort };
}

/**
 * The first page of a library list, and the sorts its menu offers. A sort
 * other than the one YouTube applied reloads the list through that option's
 * own continuation, as YouTube Music's sort menu does.
 */
async function libraryFirst(
  youtube: Innertube,
  page: string,
  sort?: string,
): Promise<{ list: RawList | undefined; sorts: string[]; sort: string | null }> {
  const first = await youtube.actions.execute("/browse", {
    browseId: page,
    client: "YTMUSIC",
    parse: true,
  });
  const menu = sortMenu(first.contents_memo?.getType(YTNodes.MusicSortFilterButton)[0]);
  const list = listIn(first.contents_memo?.getType(YTNodes.Grid, YTNodes.MusicShelf));
  const option = menu.options.find((o) => o.title === sort);
  if (!option?.reload || option.title === menu.applied) {
    return { list, sorts: menu.sorts, sort: menu.applied };
  }
  const sorted = await youtube.actions.execute("/browse", {
    continuation: option.reload,
    client: "YTMUSIC",
    parse: true,
  });
  const section = sorted.continuation_contents as { contents?: unknown } | undefined;
  return {
    list: listIn(section?.contents as readonly unknown[] | undefined),
    sorts: menu.sorts,
    sort: option.title,
  };
}

/**
 * The options of a library list's sort menu. The button reads as the sort in
 * use; each option reloads the list through a continuation of its own.
 */
export function sortMenu(node: unknown): {
  sorts: string[];
  applied: string | null;
  options: { title: string; reload: string | null }[];
} {
  const raw = node as
    | { title?: string; menu?: { options?: readonly unknown[] } | null }
    | undefined;
  const options = (raw?.menu?.options ?? []).flatMap((item) => {
    const option = item as {
      title?: string;
      endpoint?: { payload?: { commands?: readonly SortCommand[] } };
    };
    if (typeof option.title !== "string" || option.title === "") return [];
    const reload = option.endpoint?.payload?.commands?.find(
      (c) => c.browseSectionListReloadEndpoint,
    )?.browseSectionListReloadEndpoint?.continuation?.reloadContinuationData?.continuation;
    return [{ title: option.title, reload: reload ?? null }];
  });
  const sorts = options.map((o) => o.title);
  const applied = sorts.includes(raw?.title ?? "") ? raw!.title! : null;
  return { sorts, applied, options };
}

type SortCommand = {
  browseSectionListReloadEndpoint?: {
    continuation?: { reloadContinuationData?: { continuation?: string } };
  };
};

/**
 * The songs saved to the library in the order asked for: the first page of
 * rows, with a way to fetch the rest, as a long playlist arrives.
 */
export async function openLibrarySongs(
  youtube: Innertube,
  sort?: string,
): Promise<{ tracks: Track[]; more: PlaylistMore | null; sorts: string[]; sort: string | null }> {
  const first = await libraryFirst(youtube, LIBRARY_SONGS, sort);
  return {
    tracks: rowsFrom(rowsOf(first.list)).tracks,
    more: songsAfter(youtube, first.list?.continuation, 1),
    sorts: first.sorts,
    sort: first.sort,
  };
}

function songsAfter(
  youtube: Innertube,
  token: string | null | undefined,
  pages: number,
): PlaylistMore | null {
  if (!token || pages >= MAX_PLAYLIST_PAGES) return null;
  return async () => {
    const next = await youtube.actions.execute("/browse", {
      continuation: token,
      client: "YTMUSIC",
      parse: true,
    });
    const more = next.continuation_contents as RawList | undefined;
    return {
      ...rowsFrom(rowsOf(more)),
      more: songsAfter(youtube, more?.continuation, pages + 1),
    };
  };
}

/**
 * The songs in the library by the artist with channel id `id`, from the
 * library-only artist page YouTube Music opens from its Artists chip
 * (`MPLAUC…`), in YouTube's order. Bounded like the other library lists.
 */
export async function getLibraryArtistSongs(youtube: Innertube, id: string): Promise<Track[]> {
  const { items } = await libraryItems(youtube, `${LIBRARY_ARTIST_PREFIX}${id}`);
  return rowsFrom(items).tracks;
}

/** The "New playlist" tile has no browse id, so it drops out with anything else unopenable. */
export function libraryFrom(items: readonly unknown[]): BrowseCard[] {
  return cardsOf(items, "playlist");
}
