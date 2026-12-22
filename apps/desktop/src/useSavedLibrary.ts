import { useMemo } from "react";
import { queryOptions, useQuery, type Query } from "@tanstack/react-query";
import { videoIdFromTrackId, type BrowseCard, type Track, type VideoId } from "@ymusic/core";

import { engine } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { queryClient } from "./query.ts";

/**
 * The playlists, saved albums, artists and songs in the account's library,
 * for the library page's chips. Each list loads when its chip is first opened,
 * and is kept for the run, per account and sort, so switching chips is
 * instant.
 */
export type SavedState<T> =
  | { status: "loading" }
  /**
   * `loadingMore`: a long list of songs is still arriving, a page at a time.
   * `sorts`: the orders YouTube offers for the list; `sort`, the one applied.
   */
  | { status: "ready"; items: T[]; loadingMore: boolean; sorts: string[]; sort: string | null }
  | { status: "error"; error: string };

export type SavedKind = "playlists" | "albums" | "artists" | "songs";

type Ready = Extract<SavedState<BrowseCard | Track>, { status: "ready" }>;

/**
 * What a list's query holds: the ready state, with `partial` set while the
 * first load of a long list of songs is still arriving.
 */
type Loaded = Omit<Ready, "loadingMore"> & { partial?: true };

/** `sort` empty for YouTube's default order. */
function savedKey(account: string, kind: SavedKind, sort: string) {
  return ["saved", account, kind, sort] as const;
}

/**
 * Bumped by `forgetSaved` for each kind, which stops a list of that kind
 * still paging: the reload that follows owns the list from then on.
 */
const generations = new Map<SavedKind, number>();

function savedOptions(account: string, kind: SavedKind, sort: string) {
  return queryOptions({
    queryKey: savedKey(account, kind, sort),
    queryFn: () => load(account, kind, sort),
    // Kept for the run, per account and sort, like the browse pages.
    gcTime: Infinity,
  });
}

/**
 * A list, whole. Songs arrive like a long playlist: on a first load, the first
 * page shows at once and the rest as it comes. A reload keeps the list
 * showing until every page is in, rather than shrinking it to the first page.
 */
async function load(account: string, kind: SavedKind, sort: string): Promise<Loaded> {
  if (kind !== "songs") {
    const list = await engine.libraryCards(kind, sort || undefined);
    return { status: "ready", items: list.cards, sorts: list.sorts, sort: list.sort };
  }
  const key = savedKey(account, kind, sort);
  let generation = generations.get(kind) ?? 0;
  const dropped = () => (generations.get(kind) ?? 0) !== generation;
  // A list already whole stays up until its reload is; a partial one keeps
  // loading in view.
  const before = queryClient.getQueryData<Loaded>(key);
  const reload = before !== undefined && before.partial !== true;
  const first = await engine.librarySongs(sort || undefined);
  // With nothing loaded yet, TanStack Query keeps this load rather than
  // starting another, so a change made meanwhile must not stop it short.
  if (before === undefined) generation = generations.get(kind) ?? 0;
  const { sorts } = first;
  let tracks = first.tracks;
  const loaded = (): Loaded => ({ status: "ready", items: tracks, sorts, sort: first.sort });
  const show = () =>
    !reload && !dropped() && queryClient.setQueryData<Loaded>(key, { ...loaded(), partial: true });
  if (first.more !== null) show();
  for (let more = first.more; more !== null && !dropped();) {
    try {
      const next = await engine.playlistMore(more);
      tracks = [...tracks, ...next.tracks];
      more = next.more;
    } catch (error) {
      console.error("could not load the rest of the library's songs", error);
      // A reload keeps the old list rather than a shorter one.
      if (reload) throw error;
      more = null;
    }
    if (more !== null) show();
  }
  return loaded();
}

/** Marks a query's observer as reading the list without showing it (`useSaved`). */
const BACKGROUND = { background: true };

/** Whether something shows the list, rather than only reading it as search does. */
function shown(query: Query): boolean {
  return (
    query.isActive() && query.observers.some(({ options }) => options.meta?.background !== true)
  );
}

/**
 * Marks the lists of `kind`, or every list, out of date: after a save, a
 * removal, a like, or Refresh. A list on screen is fetched again at once and
 * stays there until its reload comes back; the others are fetched again the
 * next time they show. One still loading starts over. A list search only reads
 * is left as it is unless `refresh` is set, since the songs of a large library
 * take a request for every page.
 */
export function forgetSaved(kind?: SavedKind, { refresh = false } = {}): void {
  for (const k of ["playlists", "albums", "artists", "songs"] as const) {
    if (kind === undefined || kind === k) generations.set(k, (generations.get(k) ?? 0) + 1);
  }
  // An artist page's library songs (`useArtistLibrary`) change with the
  // songs, and with the albums, whose songs saving one adds.
  const changed = ({ queryKey }: Query) =>
    kind === undefined ||
    queryKey[2] === kind ||
    (queryKey[2] === "artist" && (kind === "songs" || kind === "albums"));
  const wanted = (query: Query) =>
    query.state.fetchStatus !== "idle" || (refresh ? query.isActive() : shown(query));
  void queryClient.invalidateQueries({
    queryKey: ["saved"],
    predicate: changed,
    refetchType: "none",
  });
  void queryClient.refetchQueries({
    queryKey: ["saved"],
    predicate: (query) => changed(query) && wanted(query),
  });
  // An artist page's library albums and playlists come with the page itself.
  if (kind === undefined || kind === "albums" || kind === "playlists") {
    void queryClient.invalidateQueries({ queryKey: ["browse", "artist"] });
  }
}

/**
 * After a like or unlike, which also saves or removes the song. An unliked
 * song leaves the loaded lists at once, so search does not go on marking it as
 * in the library from a copy it does not fetch again.
 */
export function savedSongRated(videoId: VideoId, liked: boolean): void {
  if (!liked) {
    queryClient.setQueriesData<Loaded>(
      { queryKey: ["saved"], predicate: ({ queryKey }) => queryKey[2] === "songs" },
      (list) => {
        if (list === undefined) return undefined;
        const items = (list.items as Track[]).filter(
          (track) => videoIdFromTrackId(track.id) !== videoId,
        );
        return items.length === list.items.length ? undefined : { ...list, items };
      },
    );
  }
  // After the edit, which would otherwise mark the lists up to date.
  forgetSaved("songs");
}

const idle: SavedState<never> = {
  status: "ready",
  items: [],
  loadingMore: false,
  sorts: [],
  sort: null,
};

/**
 * `account` null (signed out) or `kind` null (another chip) loads nothing.
 * `sort` is one of the list's `sorts`, or empty for YouTube's default.
 * `background` reads the list without showing it: it loads once, and a copy
 * marked out of date is left for the library page to fetch again.
 */
export function useSaved(
  account: string | null,
  kind: "playlists" | "albums" | "artists" | null,
  sort: string,
): SavedState<BrowseCard>;
export function useSaved(
  account: string | null,
  kind: "songs" | null,
  sort: string,
  background?: boolean,
): SavedState<Track>;
export function useSaved(
  account: string | null,
  kind: SavedKind | null,
  sort: string,
  background = false,
): SavedState<BrowseCard | Track> {
  const enabled = account !== null && kind !== null;
  const { data, status, error, isFetching } = useQuery({
    ...savedOptions(account ?? "", kind ?? "playlists", sort),
    enabled,
    ...(background && { meta: BACKGROUND, refetchOnMount: false }),
  });
  return useMemo((): SavedState<BrowseCard | Track> => {
    if (!enabled) return idle;
    if (data !== undefined) {
      const { partial, ...ready } = data;
      return { ...ready, loadingMore: isFetching && partial === true };
    }
    if (status === "error" && !isFetching) {
      return { status: "error", error: errorMessage(error) };
    }
    return { status: "loading" };
  }, [enabled, data, status, error, isFetching]);
}
