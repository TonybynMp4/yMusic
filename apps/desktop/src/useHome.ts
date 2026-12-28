import { useCallback } from "react";
import { infiniteQueryOptions, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import type { HomeChip, HomePage, HomeShelf } from "@ymusic/core";

import { engine } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { capQueries, queryClient } from "./query.ts";

export interface HomeState {
  /** Null before the first page arrives, and when it failed. */
  shelves: HomeShelf[] | null;
  chips: HomeChip[];
  /** Why the first page failed. */
  error: string | null;
  /** Asks for the first page again. */
  retry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  /** The pages already here are being fetched again. The next one waits for that. */
  refetching: boolean;
  /** The next page failed. `loadMore` asks for it again. */
  moreFailed: boolean;
  loadMore: () => void;
}

/**
 * How long Home stays as it is before opening it fetches it again. YouTube's
 * answer says how long to keep it (`maxAgeStoreSeconds`): two to three hours.
 */
export const HOME_FRESH_MS = 2 * 60 * 60 * 1000;

/** All of Home, and a few of its chips. */
capQueries(["home"], 10);

/** A page of Home, with when it was asked for. */
export interface AskedPage extends HomePage {
  askedAt: number;
}

/** When something here last made every Home fetched before it out of date. */
let changedAt = 0;

/**
 * Has Home fetched when it next opens. Not at once: YouTube makes up a new one
 * each time, and the page would change under the pointer. This is not the
 * query's own stale mark, because loading more shelves clears that.
 */
export function homeChanged(): void {
  changedAt = Date.now();
}

function homeOptions(account: string | null, params: string | null) {
  return infiniteQueryOptions({
    queryKey: ["home", account, params] as const,
    queryFn: async ({ pageParam }): Promise<AskedPage> => {
      const askedAt = Date.now();
      const page = await (pageParam === null ? engine.home(params) : engine.homeMore(pageParam));
      return { ...page, askedAt };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.more,
    staleTime: ({ state }) =>
      (state.data?.pages[0]?.askedAt ?? 0) <= changedAt ? 0 : HOME_FRESH_MS,
    // Dropped by `capQueries`, not by time.
    gcTime: Infinity,
  });
}

/** The pages of all of Home that are loaded. Asks for none. */
export function useLoadedHome(account: string | null): readonly AskedPage[] {
  const { data } = useInfiniteQuery({ ...homeOptions(account, null), enabled: false });
  return data?.pages ?? NO_PAGES;
}

const NO_PAGES: readonly AskedPage[] = [];

function combined(data: InfiniteData<AskedPage, string | null>) {
  return {
    shelves: data.pages.flatMap((page) => page.shelves),
    chips: data.pages[0]?.chips ?? [],
  };
}

/**
 * Home for `account` (null signed out), or one of its chips by its `params`.
 * The first shelves load at once and the rest a page at a time. Nothing loads
 * until `enabled`.
 */
export function useHome(
  account: string | null,
  params: string | null,
  enabled: boolean,
): HomeState {
  // By name: a rest element reads every field, and a change to any would render again.
  const {
    data,
    error,
    isError,
    isRefetching,
    isFetchNextPageError,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useInfiniteQuery({ ...homeOptions(account, params), select: combined, enabled });
  const loadMore = useCallback(() => {
    // Leaves a refetch of the pages already here to finish first.
    void fetchNextPage({ cancelRefetch: false }).then(
      ({ isFetchNextPageError: failed, error: reason }) =>
        failed && console.error("could not load more of Home", reason),
    );
  }, [fetchNextPage]);
  const retry = useCallback(() => void refetch(), [refetch]);
  return {
    shelves: data?.shelves ?? null,
    chips: data?.chips ?? [],
    error: isError && data === undefined ? errorMessage(error) : null,
    retry,
    hasMore: hasNextPage,
    loadingMore: isFetchingNextPage,
    refetching: isRefetching && !isFetchingNextPage,
    moreFailed: isFetchNextPageError,
    loadMore,
  };
}

/**
 * Fetches Home and the pages behind its Show all again: at once when on
 * screen, otherwise when next opened. An account's own Home is always fetched
 * at once, as the sidebar takes its pins from there.
 */
export function refreshHome(): void {
  void queryClient.invalidateQueries({ queryKey: ["home"] });
  // Invalidating leaves out a query that only `useLoadedHome` watches.
  for (const query of queryClient.getQueryCache().findAll({ queryKey: ["home"] })) {
    if (query.queryKey[1] === null || !query.isDisabled() || !query.state.data) continue;
    query
      // Instead of joining a next page still loading, which would not ask again.
      .fetch(undefined, { cancelRefetch: true })
      .catch((error: unknown) => console.error("could not refresh the pins from Home", error));
  }
  void queryClient.invalidateQueries({ queryKey: ["shelf"] });
}
