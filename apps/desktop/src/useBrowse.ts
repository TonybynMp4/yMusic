import { useMemo } from "react";
import {
  hashKey,
  QueryObserver,
  queryOptions,
  useQuery,
  type Query,
  type QueryKey,
  type QueryObserverResult,
  type QueryState,
} from "@tanstack/react-query";
import {
  isEndlessMix,
  type AlbumPage,
  type ArtistPage,
  type PlaylistPage,
  type Track,
} from "@ymusic/core";

import { engine } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { capQueries, queryClient } from "./query.ts";
import { HOME_FRESH_MS, homeChanged } from "./useHome.ts";

/** A browse page, by what opens it. The app's navigation stack holds these. */
export type Route =
  | { kind: "album"; id: string }
  | { kind: "artist"; id: string }
  | { kind: "playlist"; id: string };

/**
 * Anything the main area can show besides search: a YouTube Music page, local
 * files (`id` is a folder path, or empty for all of them), Home, what one of
 * its shelves' More opens, the library page, an artist's discography or
 * library songs, Recap, or the settings.
 */
export type View =
  | Route
  | { kind: "home"; id: "" }
  | ShelfView
  | { kind: "local"; id: string }
  | { kind: "library"; id: "" }
  | DiscographyView
  | ArtistLibraryView
  | { kind: "recap"; id: "" }
  | { kind: "settings"; id: "" };

/** Everything of an artist's in your library: `id` is the channel id. */
export interface ArtistLibraryView {
  kind: "artist-library";
  id: string;
  name: string;
}

/**
 * What an artist shelf's Show all opens: `id` and `params` are YouTube's own
 * (`MPAD…` and the filter), `artist` and `title` head the page.
 */
export interface DiscographyView {
  kind: "discography";
  id: string;
  params: string | null;
  artist: string;
  title: string;
}

/** What a Home shelf's More opens: `id` and `params` are YouTube's own. */
export interface ShelfView {
  kind: "shelf";
  id: string;
  params: string | null;
  title: string;
}

export function viewKey(view: View): string {
  if (view.kind === "discography" || view.kind === "shelf")
    return `${view.kind}:${view.id}:${view.params ?? ""}`;
  return `${view.kind}:${view.id}`;
}

export type Page =
  | { kind: "album"; page: AlbumPage }
  | { kind: "artist"; page: ArtistPage }
  | { kind: "playlist"; page: PlaylistPage };

export type BrowseState =
  | { status: "loading" }
  /**
   * `loadingMore`: a long playlist is still arriving, a page of rows at a
   * time. `resume`: the rest of it failed to load, and this fetches it again
   * from where it stopped. `loadMore`: an endless mix has more songs, which
   * come only when this asks for them.
   */
  | {
      status: "ready";
      page: Page;
      loadingMore: boolean;
      resume?: () => void;
      loadMore?: () => void;
    }
  | { status: "error"; error: string };

/**
 * What a browse query holds: the page, and for a playlist that stopped short
 * of its end, the engine's handle for the rows after those in `page`. Null
 * once every row is in, and while it is still loading, the handle for the
 * next page. A handle only lasts the run, so one from a persisted copy fails
 * as expired and the playlist reloads.
 *
 * An endless mix always rests with a handle, so `failed` is what says its last
 * page did not load.
 */
interface Loaded {
  page: Page;
  more: string | null;
  failed?: true;
}

function keyOf(route: Route) {
  return ["browse", route.kind, route.id] as const;
}

/**
 * Pages opened recently, so going back is instant and does not refetch, and a
 * long playlist keeps loading while you look at something else. A page stays
 * fresh for the run (see `query.ts`).
 *
 * Only the last `CACHE_LIMIT` are kept, least recently used dropped first,
 * since a page holds everything parsed for it and an evening of browsing used
 * to keep them all (docs/memory.md). A page on screen, followed by the queue,
 * or still loading is never dropped. Going back to a dropped page fetches it
 * again. A page that failed to open is fetched again when it is next shown.
 */
const CACHE_LIMIT = 10;

/** Each page's query hash, least recently opened first. */
const recency = new Set<string>();

function touch(route: Route): void {
  const hash = hashKey(keyOf(route));
  recency.delete(hash);
  recency.add(hash);
}

capQueries(["browse"], CACHE_LIMIT, (queries) => {
  // Pages already dropped leave the order here.
  const kept = new Set(queries.map((query) => query.queryHash));
  for (const hash of recency) if (!kept.has(hash)) recency.delete(hash);
  const rank = new Map([...recency].map((hash, i) => [hash, i]));
  const at = (query: Query) => rank.get(query.queryHash) ?? Infinity;
  return [...queries].sort((a, b) => at(a) - at(b));
});

function browseOptions(route: Route) {
  return queryOptions({
    queryKey: keyOf(route),
    queryFn: () => load(route),
    // Dropped by `capQueries`, not by time.
    gcTime: Infinity,
  });
}

/** Discographies, kept for the run like pages and capped the same way. */
capQueries(["discography"], CACHE_LIMIT);

export function discographyOptions(view: DiscographyView) {
  return queryOptions({
    queryKey: ["discography", view.id, view.params] as const,
    queryFn: () => engine.discography(view.id, view.params),
    // Dropped by `capQueries`, not by time.
    gcTime: Infinity,
  });
}

/** What Home's shelves open, kept and capped like discographies. */
capQueries(["shelf"], CACHE_LIMIT);

export function shelfOptions(view: ShelfView) {
  return queryOptions({
    queryKey: ["shelf", view.id, view.params] as const,
    queryFn: () => engine.shelfPage(view.id, view.params),
    // As long as the shelf it is behind.
    staleTime: HOME_FRESH_MS,
    // Dropped by `capQueries`, not by time.
    gcTime: Infinity,
  });
}

/**
 * Forgets every page, discography and Home nothing shows or follows, so the
 * next visit fetches it again.
 */
export function clearBrowseCache(): void {
  // The sidebar holds on to Home for its pins, so it stays until the next visit.
  homeChanged();
  for (const queryKey of [["browse"], ["discography"], ["home"], ["shelf"]]) {
    queryClient.removeQueries({
      queryKey,
      predicate: (query) => query.getObserversCount() === 0,
    });
  }
}

/**
 * Forgets every page and discography, for when the account changes: Liked
 * Music and My Supermix have the same id for everyone, and other pages say
 * what the account has saved. One on screen goes back to loading and is
 * fetched again.
 */
export function resetBrowseCache(): void {
  clearBrowseCache();
  for (const queryKey of [["browse"], ["discography"]]) {
    void queryClient.resetQueries({ queryKey });
  }
}

async function load(route: Route): Promise<Loaded> {
  switch (route.kind) {
    case "album":
      return { page: { kind: "album", page: await engine.album(route.id) }, more: null };
    case "artist":
      return { page: { kind: "artist", page: await engine.artist(route.id) }, more: null };
    case "playlist":
      return loadPlaylist(route.id);
  }
}

type FirstPage = Awaited<ReturnType<typeof engine.playlist>>;

/** A playlist's rows: its tracks, and each one's id within the playlist. */
interface Rows {
  tracks: readonly Track[];
  itemIds: readonly (string | null)[];
}

/**
 * A playlist, from wherever its copy here stands. With no copy, from the
 * first page. With a copy that stopped short, a Retry: from the page that
 * failed. With a whole copy, invalidated or from an earlier run, a reload
 * that keeps the rows showing until it catches up.
 */
async function loadPlaylist(id: string): Promise<Loaded> {
  const key = keyOf({ kind: "playlist", id });
  const live = claim(key);
  const before = queryClient.getQueryData<Loaded>(key);
  if (isEndlessMix(id)) return loadMix(id, before);
  if (before?.page.kind !== "playlist") return stream(id, live, await firstPage(id), null);
  if (before.more !== null) return resume(id, live, before.page.page, before.more);
  return stream(id, live, await playlistStart(id), before.page.page);
}

/**
 * One page of an endless mix: the first, or the one after those in `before`.
 * Fetching the rest as a playlist does would never finish.
 */
async function loadMix(id: string, before: Loaded | undefined): Promise<Loaded> {
  if (before?.page.kind !== "playlist" || before.more === null) {
    const { page, more } = await playlistStart(id);
    return { page: { kind: "playlist", page }, more };
  }
  const shown = before.page.page;
  let next: Rows & { more: string | null };
  try {
    next = await mixPage(id, shown, before.more);
  } catch (error) {
    console.error("could not load more of the mix", error);
    return { ...before, failed: true };
  }
  // The page as it stands now, so an edit made meanwhile is kept.
  const current = queryClient.getQueryData<Loaded>(keyOf({ kind: "playlist", id }));
  const base = current?.page.kind === "playlist" ? current.page.page : shown;
  return {
    page: {
      kind: "playlist",
      page: {
        ...base,
        tracks: [...shown.tracks, ...next.tracks],
        itemIds: [...shown.itemIds, ...next.itemIds],
      },
    },
    more: next.more,
  };
}

/**
 * The songs after those `shown`. With the handle expired, the mix starts over,
 * and the songs already shown are left out.
 */
async function mixPage(
  id: string,
  shown: PlaylistPage,
  handle: string,
): Promise<Rows & { more: string | null }> {
  try {
    return await engine.playlistMore(handle);
  } catch (error) {
    if (!expired(error)) throw error;
  }
  const { page, more } = await playlistStart(id);
  const known = new Set(shown.tracks.map((track) => track.id));
  const fresh = page.tracks.map((track) => !known.has(track.id));
  return {
    tracks: page.tracks.filter((_, i) => fresh[i]),
    itemIds: page.itemIds.filter((_, i) => fresh[i]),
    more,
  };
}

const FIRST_PAGE_RETRY_MS = 500;

/**
 * A playlist's first page, tried twice: a long playlist's first request is
 * the slow one, and one that times out often succeeds straight after.
 */
async function playlistStart(id: string): Promise<FirstPage> {
  try {
    return await engine.playlist(id);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, FIRST_PAGE_RETRY_MS));
    return engine.playlist(id);
  }
}

/** The fetch each query is running, so one superseded or dropped stops writing. */
const runs = new WeakMap<Query, object>();

/**
 * Marks the fetch starting now as the one that owns the page. The answer is
 * false once a newer fetch (Refresh) has started, or the page was forgotten.
 */
function claim(key: QueryKey): () => boolean {
  const cache = queryClient.getQueryCache();
  const query = cache.get(hashKey(key));
  const run = {};
  if (query) runs.set(query, run);
  return () =>
    query !== undefined && cache.get(query.queryHash) === query && runs.get(query) === run;
}

/**
 * Continues `shown` from `more`, the page that failed, reloading if its
 * handle has expired. Failing again leaves it as it was.
 */
async function resume(
  id: string,
  live: () => boolean,
  shown: PlaylistPage,
  more: string,
): Promise<Loaded> {
  const stopped: Loaded = { page: { kind: "playlist", page: shown }, more };
  try {
    const next = await engine.playlistMore(more);
    return await stream(
      id,
      live,
      {
        page: {
          ...shown,
          tracks: [...shown.tracks, ...next.tracks],
          itemIds: [...shown.itemIds, ...next.itemIds],
        },
        more: next.more,
      },
      null,
    );
  } catch (error) {
    if (!expired(error)) {
      console.error("could not load the rest of the playlist", error);
      return stopped;
    }
  }
  try {
    return await stream(id, live, await playlistStart(id), shown);
  } catch (error) {
    console.error("could not reload the playlist", error);
    return stopped;
  }
}

/** Playlists just created, with how many songs each should have. */
const created = new Map<string, number>();

/** How many times a new playlist is fetched before its page shows whatever came back. */
const NEW_PLAYLIST_TRIES = 5;

/**
 * A playlist's first page. YouTube can take a few seconds to serve a playlist
 * just created, answering with an empty page meanwhile, so one of those is
 * fetched until the page has its title and songs.
 */
async function firstPage(id: string): Promise<FirstPage> {
  const tracks = created.get(id);
  if (tracks === undefined) return playlistStart(id);
  for (let attempt = 1; ; attempt++) {
    const first = await playlistStart(id);
    // A first page with more to come is full, so the songs are all there.
    const served =
      first.page.title !== "" && (first.more !== null || first.page.tracks.length >= tracks);
    if (served || attempt === NEW_PLAYLIST_TRIES) {
      created.delete(id);
      return first;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 500));
  }
}

/**
 * How often, at most, rows arriving for a long playlist are shown. Each
 * showing re-renders the page and updates a queue following it, so rows are
 * gathered between showings rather than shown a page of a hundred at a time.
 */
const PUBLISH_EVERY_MS = 250;

/**
 * Shows a playlist's first page, then the rest as it arrives, so a long
 * playlist is browsable at once and complete in the end. The rows arrive
 * through `setQueryData` while the query is still fetching, and the query
 * settles once every row is in, or with the handle of a page that failed.
 * Each showing keeps the page as it stands apart from its rows, so an edit
 * made meanwhile (a rename, say) is kept. `live` turns false when a newer
 * fetch takes over, which stops this one.
 *
 * `held` are the rows already on screen when reloading, kept there until as
 * many have arrived again. A reload that fails before then throws, leaving
 * them and the copy's handle as they were.
 */
async function stream(
  id: string,
  live: () => boolean,
  first: FirstPage,
  held: Rows | null,
): Promise<Loaded> {
  const key = keyOf({ kind: "playlist", id });

  const header = first.page;
  const tracks = [...header.tracks];
  const itemIds = [...header.itemIds];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;

  const caughtUp = () => held === null || tracks.length >= held.tracks.length;
  const loaded = (rows: Rows, more: string | null): Loaded => {
    const current = queryClient.getQueryData<Loaded>(key);
    const base = current?.page.kind === "playlist" ? current.page.page : header;
    return {
      page: {
        kind: "playlist",
        page: { ...base, tracks: [...rows.tracks], itemIds: [...rows.itemIds] },
      },
      more,
    };
  };
  const publish = (more: string | null) => {
    clearTimeout(timer);
    timer = undefined;
    last = Date.now();
    if (live()) queryClient.setQueryData(key, loaded({ tracks, itemIds }, more));
  };
  // Shows what has arrived now, or when the current interval is up.
  const progress = (more: string) => {
    if (!caughtUp() || timer !== undefined) return;
    const wait = last + PUBLISH_EVERY_MS - Date.now();
    if (wait <= 0) publish(more);
    else timer = setTimeout(() => publish(more), wait);
  };

  // A playlist of one page is shown once, as the query's result.
  if (first.more !== null && caughtUp()) publish(first.more);
  else last = Date.now();

  for (let more = first.more; more !== null;) {
    if (!live()) break;
    const handle: string = more;
    try {
      const next = await engine.playlistMore(handle);
      tracks.push(...next.tracks);
      itemIds.push(...next.itemIds);
      more = next.more;
    } catch (error) {
      console.error("could not load the rest of the playlist", error);
      clearTimeout(timer);
      if (!caughtUp()) throw error;
      return loaded({ tracks, itemIds }, handle);
    }
    if (more !== null) progress(more);
  }
  clearTimeout(timer);
  // Complete: the playlist may have shrunk since the rows held were shown.
  return loaded({ tracks, itemIds }, null);
}

/** The engine's answer for a continuation it no longer holds (`playlistMore`). */
function expired(error: unknown): boolean {
  return errorMessage(error).includes("expired");
}

/**
 * The route to a playlist just created with `tracks` songs, fetched afresh.
 * Without the wait in `firstPage`, the empty page YouTube serves at first
 * would be kept for the rest of the run.
 */
export function newPlaylistRoute(id: string, tracks: number): Route {
  const route: Route = { kind: "playlist", id };
  queryClient.removeQueries({ queryKey: keyOf(route), exact: true });
  created.set(id, tracks);
  touch(route);
  void queryClient.prefetchQuery(browseOptions(route));
  return route;
}

/** The parts of a query's state a page's state comes from. */
type Snapshot = Pick<QueryState<Loaded | undefined>, "data" | "status" | "fetchStatus" | "error">;

function stateOf(route: Route, state: Snapshot): BrowseState {
  const { data } = state;
  if (data === undefined) {
    return state.status === "error" && state.fetchStatus === "idle"
      ? { status: "error", error: errorMessage(state.error) }
      : { status: "loading" };
  }
  const fetching = state.fetchStatus !== "idle";
  // Stopped short, or a reload failed and left the copy before it showing.
  const reloadFailed = route.kind === "playlist" && state.status === "error";
  if (!fetching && !reloadFailed && !data.failed && data.more !== null && isEndlessMix(route.id)) {
    return { status: "ready", page: data.page, loadingMore: false, loadMore: () => retry(route) };
  }
  const stopped = data.more !== null || reloadFailed;
  if (!fetching && stopped) {
    return { status: "ready", page: data.page, loadingMore: false, resume: () => retry(route) };
  }
  return { status: "ready", page: data.page, loadingMore: route.kind === "playlist" && fetching };
}

/** Fetches a playlist from where it stopped, or reloads one that is whole. */
function retry(route: Route): void {
  queryClient.fetchQuery({ ...browseOptions(route), staleTime: 0 }).catch(() => {});
}

/** A page's state now, outside React, starting its load if nothing has. */
export function browseState(route: Route): BrowseState {
  touch(route);
  const key = keyOf(route);
  if (queryClient.getQueryState(key) === undefined) {
    void queryClient.prefetchQuery(browseOptions(route));
  }
  return stateOf(route, queryClient.getQueryState<Loaded>(key) ?? pending);
}

const pending: Snapshot = {
  data: undefined,
  status: "pending",
  fetchStatus: "fetching",
  error: null,
};

export function useBrowse(route: Route): BrowseState {
  touch(route);
  const { data, status, fetchStatus, error } = useQuery(browseOptions(route));
  const { kind, id } = route;
  return useMemo(
    () => stateOf({ kind, id } as Route, { data, status, fetchStatus, error }),
    [kind, id, data, status, fetchStatus, error],
  );
}

/** Watches a page from outside React, fetching it if it needs to be. */
function observe(
  route: Route,
  listener: (result: QueryObserverResult<Loaded>) => void,
): () => void {
  touch(route);
  const observer = new QueryObserver(queryClient, browseOptions(route));
  const stop = observer.subscribe(listener);
  listener(observer.getCurrentResult());
  return stop;
}

/**
 * Follows a playlist as it loads: `listener` gets every track so far, now and
 * on each page that arrives, and whether more are still coming. For the queue,
 * so playing a long playlist queues all of it and not just the first page.
 * While it follows, the playlist is not dropped from the cache.
 */
export function followPlaylist(
  id: string,
  listener: (tracks: readonly Track[], loading: boolean) => void,
): () => void {
  let told: { tracks: readonly Track[]; loading: boolean } | null = null;
  return observe({ kind: "playlist", id }, ({ data, status, fetchStatus }) => {
    const loading = fetchStatus !== "idle";
    let tracks: readonly Track[];
    if (data?.page.kind === "playlist") tracks = data.page.page.tracks;
    else if (data === undefined && status === "error" && !loading) tracks = [];
    else return;
    if (told?.tracks === tracks && told.loading === loading) return;
    told = { tracks, loading };
    listener(tracks, loading);
  });
}

/**
 * A page once it has fully arrived, every row of a long playlist included:
 * for acting on one without opening it, as its menu does.
 */
export function settledPage(route: Route): Promise<Page> {
  return new Promise((resolve, reject) => {
    let stop: (() => void) | null = null;
    let done = false;
    stop = observe(route, ({ data, status, fetchStatus, error }) => {
      if (done || status === "pending" || fetchStatus !== "idle") return;
      done = true;
      // Deferred: the first answer can come before `observe` returns.
      queueMicrotask(() => stop?.());
      if (data !== undefined) resolve(data.page);
      else reject(error instanceof Error ? error : new Error(errorMessage(error)));
    });
    if (done) stop();
  });
}

/**
 * Changes a page already loaded, after an action whose outcome is known
 * (saving it to the library, say), so it shows without a refetch.
 */
export function patchPage(route: Route, patch: (page: Page) => Page): void {
  queryClient.setQueryData<Loaded>(
    keyOf(route),
    (loaded) => loaded && { ...loaded, page: patch(loaded.page) },
  );
}

/**
 * Fetches a page afresh, for when an edit YouTube refused has left the copy
 * here out of step. The copy shows until the new one is in.
 */
export function refreshPage(route: Route): void {
  const key = keyOf(route);
  // A playlist that stopped short reloads rather than resuming.
  queryClient.setQueryData<Loaded>(key, (loaded) => loaded && { ...loaded, more: null });
  void queryClient.invalidateQueries({ queryKey: key, exact: true });
}

/**
 * For a playlist changed from outside its page (songs saved to it from a
 * menu): marks its copy stale, as Refresh does, so a copy on screen is fetched
 * again and one kept for later is fetched on the next visit. `id` may carry
 * the `VL` browse prefix.
 */
export function playlistChanged(id: string): void {
  const bare = id.startsWith("VL") ? id.slice(2) : id;
  for (const key of [bare, `VL${bare}`]) refreshPage({ kind: "playlist", id: key });
}

/** Drops a page that no longer exists, such as a playlist just deleted. */
export function forgetPage(route: Route): void {
  queryClient.removeQueries({ queryKey: keyOf(route), exact: true });
}
