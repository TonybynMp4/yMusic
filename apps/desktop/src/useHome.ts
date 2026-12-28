import { useCallback } from "react";
import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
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

function combined(data: InfiniteData<HomePage, string | null>) {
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
  } = useInfiniteQuery({
    queryKey: ["home", account, params],
    queryFn: ({ pageParam }) =>
      pageParam === null ? engine.home(params) : engine.homeMore(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.more,
    select: combined,
    enabled,
    staleTime: HOME_FRESH_MS,
    // Dropped by `capQueries`, not by time.
    gcTime: Infinity,
  });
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
 * screen, otherwise when next opened.
 */
export function refreshHome(): void {
  void queryClient.invalidateQueries({ queryKey: ["home"] });
  void queryClient.invalidateQueries({ queryKey: ["shelf"] });
}
