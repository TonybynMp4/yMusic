import { useEffect, useMemo } from "react";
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
  isMix,
  videoIdFromTrackId,
  type AlbumPage,
  type ArtistPage,
  type PlaylistPage,
  type Track,
} from "@ymusic/core";
import type { AddedToPlaylist } from "@ymusic/youtube";

import { engine } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { capQueries, queryClient } from "./query.ts";

/**
 * A browse page, by what opens it. The app's navigation stack holds these. A
 * playlist's id is the bare one, without the `VL` its browse id carries.
 */
export type Route =
  | { kind: "album"; id: string }
  | { kind: "artist"; id: string }
  | { kind: "playlist"; id: string };

/**
 * Anything the main area can show besides search: a YouTube Music page, local
 * files (`id` is a folder path, or empty for all of them), the library page,
 * an artist's discography or library songs, or the settings.
 */
export type View =
  | Route
  | { kind: "local"; id: string }
  | { kind: "library"; id: "" }
  | DiscographyView
  | ArtistLibraryView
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

export function viewKey(view: View): string {
  if (view.kind === "discography") return `${view.kind}:${view.id}:${view.params ?? ""}`;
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
   * from where it stopped.
   */
  | { status: "ready"; page: Page; loadingMore: boolean; resume?: () => void }
  | { status: "error"; error: string };

/**
 * What a browse query holds: the page, and for a playlist that stopped short
 * of its end, the engine's handle for the rows after those in `page`. Null
 * once every row is in, and while it is still loading, the handle for the
 * next page. A handle only lasts the run, so one from a persisted copy fails
 * as expired and the playlist reloads.
 */
interface Loaded {
  page: Page;
  more: string | null;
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

/**
 * Forgets every page and discography nothing shows or follows, so the next
 * visit fetches it again.
 */
export function clearBrowseCache(): void {
  for (const queryKey of [["browse"], ["discography"]]) {
    queryClient.removeQueries({
      queryKey,
      predicate: (query) => query.getObserversCount() === 0,
    });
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
  if (before?.page.kind !== "playlist") return stream(id, live, await firstPage(id), null);
  if (before.more !== null) return resume(id, live, before.page.page, before.more);
  const checked = differing.get(id);
  differing.delete(id);
  return stream(id, live, checked ?? (await playlistStart(id)), before.page.page);
}

/** First pages `checkPlaylist` found to differ from the copy here, for the reload it starts. */
const differing = new Map<string, FirstPage>();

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
 * A reload takes the title, cover and the rest of the header from YouTube too,
 * apart from what was edited here meanwhile or just before (a rename, say),
 * which is kept. `live` turns false when a newer fetch takes over, which stops
 * this one.
 *
 * `held` are the rows already on screen when reloading, kept there until as
 * many have arrived again. A reload that fails before then throws, leaving
 * them and the copy's handle as they were.
 */
async function stream(
  id: string,
  live: () => boolean,
  first: FirstPage,
  held: PlaylistPage | null,
): Promise<Loaded> {
  const key = keyOf({ kind: "playlist", id });
  const editsFrom = Date.now() - CHECK_AFTER_MS;

  const header = first.page;
  const tracks = [...header.tracks];
  const itemIds = [...header.itemIds];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;

  const caughtUp = () => held === null || tracks.length >= held.tracks.length;
  const loaded = (rows: Rows, more: string | null): Loaded => {
    const current = queryClient.getQueryData<Loaded>(key);
    const shown = current?.page.kind === "playlist" ? current.page.page : header;
    const base = held === null ? shown : { ...header, ...editsSince(id, editsFrom) };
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
  const stopped = data.more !== null || (route.kind === "playlist" && state.status === "error");
  if (!fetching && stopped) {
    return { status: "ready", page: data.page, loadingMore: false, resume: () => retry(route) };
  }
  return { status: "ready", page: data.page, loadingMore: route.kind === "playlist" && fetching };
}

/** Fetches a playlist that stopped short again, from where it stopped, or reloads it. */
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
  const loaded = queryClient.getQueryData<Loaded>(keyOf(route));
  if (loaded === undefined) return;
  const page = patch(loaded.page);
  if (loaded.page.kind === "playlist" && page.kind === "playlist") {
    noteEdits(route.id, loaded.page.page, page.page);
  }
  queryClient.setQueryData<Loaded>(keyOf(route), { ...loaded, page });
}

/**
 * What was last edited here of each playlist itself, and when, by the part of
 * its page. For a few seconds after an edit YouTube can still answer with the
 * playlist from before it, so a reload lays these over that answer.
 */
const edits = new Map<string, Map<string, { value: unknown; at: number }>>();

/** The parts that come with the rows, which a reload replaces together. */
const ROW_PARTS = new Set(["tracks", "itemIds", "trackCount", "length"]);

function noteEdits(id: string, before: PlaylistPage, after: PlaylistPage): void {
  const parts = edits.get(id) ?? new Map<string, { value: unknown; at: number }>();
  for (const [part, value] of Object.entries(after)) {
    if (ROW_PARTS.has(part) || value === before[part as keyof PlaylistPage]) continue;
    parts.set(part, { value, at: Date.now() });
    edits.set(id, parts);
  }
}

/** The parts of a playlist edited here since `from`, as they were last set. */
function editsSince(id: string, from: number): Partial<PlaylistPage> {
  const recent = [...(edits.get(id) ?? [])].filter(([, { at }]) => at > from);
  return Object.fromEntries(recent.map(([part, { value }]) => [part, value]));
}

/**
 * Fetches a page afresh, for when an edit YouTube refused has left the copy
 * here out of step. The copy shows until the new one is in. One that nothing
 * shows is fetched on the next visit, unless it is still loading: that load
 * would clear the mark as it ends, so it starts over now.
 */
export function refreshPage(route: Route): void {
  const key = keyOf(route);
  // A playlist that stopped short reloads rather than resuming.
  queryClient.setQueryData<Loaded>(key, (loaded) => loaded && { ...loaded, more: null });
  const loading = queryClient.getQueryState(key)?.fetchStatus === "fetching";
  void queryClient.invalidateQueries({
    queryKey: key,
    exact: true,
    refetchType: loading ? "all" : "active",
  });
}

/**
 * How old a playlist's copy gets before opening it looks for changes. An edit
 * made here counts as fresh, and for a few seconds after one YouTube can still
 * answer with the playlist from before it.
 */
const CHECK_AFTER_MS = 30_000;

/** The playlists `checkPlaylist` is asking about. */
const checking = new Set<string>();

/**
 * Looks for changes made to a playlist elsewhere, such as on a phone, by
 * fetching its first page alone. The same rows and song count leave the copy
 * here as it is, with the title, cover and so on brought up to date. Anything
 * else reloads the playlist, starting from the page just fetched. Changes past
 * the first page that leave the count the same go unseen until Refresh: songs
 * reordered, or as many added as removed. A mix is left alone: YouTube answers
 * it with other songs each time, so it would never match.
 *
 * Done beside the query rather than as a refetch of it, which would hold off
 * moving and removing rows on every visit and show a failed check as an error.
 */
export async function checkPlaylist(id: string): Promise<void> {
  if (isMix(id)) return;
  const route: Route = { kind: "playlist", id };
  const page = settledCopy(route);
  if (page === null || checking.has(id)) return;
  const { dataUpdatedAt } = queryClient.getQueryState(keyOf(route))!;
  if (Date.now() - dataUpdatedAt < CHECK_AFTER_MS) return;
  checking.add(id);
  let unused: string | null = null;
  try {
    const first = await engine.playlist(id);
    unused = first.more;
    // Edited, reloaded or dropped meanwhile: this answer may be from before that.
    if (settledCopy(route) !== page) return;
    if (sameRows(page, first)) {
      const { tracks, itemIds } = page;
      queryClient.setQueryData<Loaded>(keyOf(route), {
        page: { kind: "playlist", page: { ...first.page, tracks, itemIds } },
        more: null,
      });
    } else {
      unused = null;
      differing.set(id, first);
      retry(route);
    }
  } catch (error) {
    console.error("could not check the playlist for changes", error);
  } finally {
    checking.delete(id);
    if (unused !== null) void engine.releasePlaylistMore(unused);
  }
}

/** The copy of a playlist here, or null when it is missing, incomplete, loading or out of date. */
function settledCopy(route: Route): PlaylistPage | null {
  const state = queryClient.getQueryState<Loaded>(keyOf(route));
  if (state?.fetchStatus !== "idle" || state.isInvalidated) return null;
  const { data } = state;
  return data?.page.kind === "playlist" && data.more === null ? data.page.page : null;
}

/** Whether a playlist's first page and song count match a whole copy of it. */
function sameRows(copy: PlaylistPage, { page, more }: FirstPage): boolean {
  const whole =
    more === null
      ? page.tracks.length === copy.tracks.length
      : page.trackCount === copy.trackCount && page.tracks.length <= copy.tracks.length;
  return (
    whole &&
    page.tracks.every(
      (track, i) => track.id === copy.tracks[i]!.id && page.itemIds[i] === copy.itemIds[i],
    )
  );
}

/** Checks a playlist for changes when its page opens, and when the window gets focus back. */
export function usePlaylistCheck(id: string): void {
  useEffect(() => {
    const check = () => void checkPlaylist(id);
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [id]);
}

/** Refresh: fetches the playlist on screen afresh, and any other kept here on its next visit. */
export function refreshPlaylists(): void {
  for (const { queryKey } of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["browse", "playlist"] }))
    refreshPage({ kind: "playlist", id: queryKey[2] as string });
}

/**
 * For a playlist changed from outside its page (a saved mix swapped for its
 * edited copy): marks its copy stale, as Refresh does, so a copy on screen is
 * fetched again and one kept for later is fetched on the next visit.
 */
export function playlistChanged(id: string): void {
  refreshPage({ kind: "playlist", id });
}

/**
 * Puts songs just saved to a playlist into the copy here, so one on screen
 * shows them without downloading every row again. `added` is what YouTube
 * answered, and names the rows, so they can be moved and removed at once.
 *
 * Falls back to `playlistChanged` when the copy cannot be trusted to line up:
 * it is still loading or already out of date, YouTube did not name the rows,
 * where they went is unclear, or its count says this copy is missing others.
 */
export function playlistGained(id: string, tracks: readonly Track[], added: AddedToPlaylist): void {
  const byVideo = new Map<string | null, Track>(
    tracks.map((track) => [videoIdFromTrackId(track.id), track]),
  );
  const rows = added.items.flatMap(({ videoId, itemId }) => {
    const track = byVideo.get(videoId);
    return track ? [{ track, itemId }] : [];
  });
  const named = rows.length > 0 && rows.length === added.items.length;
  const route: Route = { kind: "playlist", id };
  const page = named ? settledCopy(route) : null;
  // A load that finished while the save was in flight may have them already.
  const has = new Set(page?.itemIds);
  const fresh = rows.filter((row) => !has.has(row.itemId));
  // A count these rows do not add up to means the copy is missing songs added
  // elsewhere, or was read from an outdated answer. Told from YouTube's own
  // count, which takes in unavailable songs that have no row here.
  const before = page?.trackCount ?? page?.tracks.length ?? 0;
  const at =
    page !== null && before + fresh.length === added.count
      ? placeOf(page, rows[0]!.track, added.first)
      : null;
  if (page === null || at === null) {
    playlistChanged(id);
    return;
  }
  patchPage(route, () => ({
    kind: "playlist",
    page: {
      ...page,
      tracks: page.tracks.toSpliced(at, 0, ...fresh.map((row) => row.track)),
      itemIds: page.itemIds.toSpliced(at, 0, ...fresh.map((row) => row.itemId)),
      trackCount: added.count,
      thumbnails: added.thumbnails.length > 0 ? added.thumbnails : page.thumbnails,
    },
  }));
}

/**
 * The index new rows went in at, the top or the end, told by the song the
 * playlist now opens on (`first`). `added` is the first of the new songs. Null
 * when neither place explains it, or both would: a playlist changed elsewhere,
 * or the song it opens on saved to it again.
 */
function placeOf(page: PlaylistPage, added: Track, first: string | null): number | null {
  if (page.tracks.length === 0) return 0;
  if (first === null) return null;
  const top = videoIdFromTrackId(added.id) === first;
  const end = videoIdFromTrackId(page.tracks[0]!.id) === first;
  if (top === end) return null;
  return top ? 0 : page.tracks.length;
}

/** Drops a page that no longer exists, such as a playlist just deleted. */
export function forgetPage(route: Route): void {
  queryClient.removeQueries({ queryKey: keyOf(route), exact: true });
}
