import { useCallback, useEffect, useReducer, useRef, type RefObject } from "react";
import { videoIdFromTrackId, type Track } from "@ymusic/core";
import {
  heardTrack,
  matcherPick,
  type CandidateKind,
  type MatcherPick,
  type ReviewSong,
} from "@ymusic/ipc";

import { engine } from "../engine.ts";
import {
  defaultSearchQuery,
  libraryStatusOf,
  needsVideoFallback,
  parseRateLimitError,
  shouldPreferVideos,
  songCandidatesFrom,
  type LibraryLookup,
} from "../matchReview.ts";

export const CANDIDATES_STEP = 10;
export const BATCH_CONCURRENCY = 4;
const RULE_CANDIDATE_WINDOW = 20;
/** Batches up to 10 items run at full speed; larger batches pace starts gently. */
const PACE_AFTER_ITEMS = 10;
const PACE_DELAY_MS = 300;
const MAX_CONSECUTIVE_BATCH_ERRORS = 3;

export interface RowSearch {
  seq: number;
  draftQuery: string;
  submittedQuery: string;
  kind: CandidateKind;
  fellBackToVideos: boolean;
  loading: boolean;
  error: string | null;
  modelError: string | null;
  candidates: Track[];
  visibleCount: number;
  more: string | null;
  loadingMore: boolean;
  moreError: string | null;
  selfMatch: Track | null;
  pick: MatcherPick | null;
  scoresById: Record<string, number | null>;
  /** The last finished search, shown again if this one is cancelled. */
  before: RowSearch | null;
}

/** Whether a batch still has to search a row: it never was, or the search failed. */
export function needsSearch(row: RowSearch | undefined): boolean {
  return !row || (!row.loading && row.error !== null);
}

export interface SourceInfo {
  durationMs: number | null;
  counterpart: string | null;
}

interface BatchProgress {
  done: number;
  total: number;
}

interface SearchState {
  rows: Record<string, RowSearch>;
  sourceInfo: Record<string, SourceInfo>;
  batchProgress: BatchProgress | null;
  batchNotice: string | null;
}

type Action =
  | { type: "SET_DRAFT"; id: string; draftQuery: string }
  | {
      type: "SEARCH_START";
      id: string;
      seq: number;
      submittedQuery: string;
      syncDraft: boolean;
      kind: CandidateKind;
    }
  | {
      type: "SEARCH_DONE";
      id: string;
      seq: number;
      kind: CandidateKind;
      fellBackToVideos: boolean;
      candidates: Track[];
      more: string | null;
      selfMatch: Track | null;
      pick: MatcherPick | null;
      scoresById: Record<string, number | null>;
      modelError: string | null;
    }
  | { type: "SEARCH_ERROR"; id: string; seq: number; error: string }
  | { type: "SEARCH_CANCELLED"; id: string; seq: number }
  | { type: "SHOW_MORE_LOCAL"; id: string }
  | { type: "LOAD_MORE_START"; id: string; seq: number }
  | {
      type: "LOAD_MORE_DONE";
      id: string;
      seq: number;
      added: Track[];
      more: string | null;
      selfMatch: Track | null;
    }
  | { type: "LOAD_MORE_ERROR"; id: string; seq: number; error: string; expired: boolean }
  | { type: "SET_SOURCE_INFO"; id: string; info: SourceInfo }
  | { type: "CLEAR_ROW"; id: string }
  | { type: "SET_BATCH_PROGRESS"; progress: BatchProgress | null }
  | { type: "SET_BATCH_NOTICE"; notice: string | null };

const INITIAL_STATE: SearchState = {
  rows: {},
  sourceInfo: {},
  batchProgress: null,
  batchNotice: null,
};

function reducer(state: SearchState, action: Action): SearchState {
  switch (action.type) {
    case "SET_DRAFT": {
      const prev = state.rows[action.id];
      if (!prev) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: { ...prev, draftQuery: action.draftQuery },
        },
      };
    }
    case "SEARCH_START": {
      const prev = state.rows[action.id];
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: {
            seq: action.seq,
            draftQuery: action.syncDraft || !prev ? action.submittedQuery : prev.draftQuery,
            submittedQuery: action.submittedQuery,
            kind: action.kind,
            fellBackToVideos: false,
            loading: true,
            error: null,
            modelError: null,
            candidates: prev?.candidates ?? [],
            visibleCount: CANDIDATES_STEP,
            more: null,
            loadingMore: false,
            moreError: null,
            selfMatch: null,
            pick: null,
            scoresById: {},
            before: prev?.loading ? prev.before : (prev ?? null),
          },
        },
      };
    }
    case "SEARCH_DONE": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: {
            ...prev,
            kind: action.kind,
            fellBackToVideos: action.fellBackToVideos,
            loading: false,
            error: null,
            modelError: action.modelError,
            candidates: action.candidates,
            visibleCount: CANDIDATES_STEP,
            more: action.more,
            loadingMore: false,
            moreError: null,
            selfMatch: action.selfMatch,
            pick: action.pick,
            scoresById: action.scoresById,
            before: null,
          },
        },
      };
    }
    case "SEARCH_ERROR": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: {
            ...prev,
            loading: false,
            error: action.error,
            before: null,
          },
        },
      };
    }
    case "SEARCH_CANCELLED": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq || !prev.loading) return state;
      const rows = { ...state.rows };
      if (prev.before) {
        rows[action.id] = { ...prev.before, seq: action.seq, draftQuery: prev.draftQuery };
      } else {
        delete rows[action.id];
      }
      return { ...state, rows };
    }
    case "SHOW_MORE_LOCAL": {
      const prev = state.rows[action.id];
      if (!prev) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: { ...prev, visibleCount: prev.visibleCount + CANDIDATES_STEP },
        },
      };
    }
    case "LOAD_MORE_START": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: { ...prev, loadingMore: true, moreError: null },
        },
      };
    }
    case "LOAD_MORE_DONE": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq) return state;
      const seen = new Set(prev.candidates.map((c) => c.id));
      const deduped = action.added.filter((c) => !seen.has(c.id));
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: {
            ...prev,
            candidates: [...prev.candidates, ...deduped],
            visibleCount: prev.visibleCount + CANDIDATES_STEP,
            more: action.more,
            loadingMore: false,
            moreError: null,
            selfMatch: prev.selfMatch ?? action.selfMatch,
          },
        },
      };
    }
    case "LOAD_MORE_ERROR": {
      const prev = state.rows[action.id];
      if (!prev || prev.seq !== action.seq) return state;
      return {
        ...state,
        rows: {
          ...state.rows,
          [action.id]: {
            ...prev,
            // A page that only failed to load can be asked for again.
            more: action.expired ? null : prev.more,
            loadingMore: false,
            moreError: action.error,
          },
        },
      };
    }
    case "SET_SOURCE_INFO":
      return {
        ...state,
        sourceInfo: { ...state.sourceInfo, [action.id]: action.info },
      };
    case "CLEAR_ROW": {
      if (!(action.id in state.rows)) return state;
      const next = { ...state.rows };
      delete next[action.id];
      return { ...state, rows: next };
    }
    case "SET_BATCH_PROGRESS":
      return { ...state, batchProgress: action.progress };
    case "SET_BATCH_NOTICE":
      return { ...state, batchNotice: action.notice };
  }
}

/** Lets a lookup fail quietly, except by a rate limit, which has to stop the batch. */
function nullUnlessRateLimited(err: unknown): null {
  if (parseRateLimitError(err).isRateLimit) throw err;
  return null;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function useMatchSearch(
  lookupRef: RefObject<LibraryLookup>,
  useAccountCounterpart: boolean,
) {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE);
  const rowsRef = useRef(state.rows);
  const sourceInfoRef = useRef(state.sourceInfo);
  const seqRef = useRef<Record<string, number>>({});
  const batchAbortRef = useRef<AbortController | null>(null);
  /** The search in flight for each row, whether started by hand or by a batch. */
  const searchesRef = useRef(new Map<string, AbortController>());
  /** Rows linked or kept separate, which a running batch must not search. */
  const resolvedIdsRef = useRef(new Set<string>());
  const useCounterpartRef = useRef(useAccountCounterpart);

  useEffect(() => {
    rowsRef.current = state.rows;
  }, [state.rows]);
  useEffect(() => {
    sourceInfoRef.current = state.sourceInfo;
  }, [state.sourceInfo]);
  useEffect(() => {
    useCounterpartRef.current = useAccountCounterpart;
  }, [useAccountCounterpart]);

  const setDraftQuery = useCallback((id: string, draftQuery: string) => {
    dispatch({ type: "SET_DRAFT", id, draftQuery });
  }, []);

  const clearRow = useCallback((id: string) => {
    resolvedIdsRef.current.add(id);
    seqRef.current[id] = (seqRef.current[id] ?? 0) + 1;
    searchesRef.current.get(id)?.abort();
    dispatch({ type: "CLEAR_ROW", id });
  }, []);

  /**
   * Takes the review list as it now stands: a row back in it, such as one
   * restored or unlinked, can be searched again. Resolved rows it no longer
   * has stay skipped, because a running batch still holds the older list.
   */
  const syncUnmatched = useCallback((items: readonly ReviewSong[]) => {
    for (const item of items) resolvedIdsRef.current.delete(item.song.id);
  }, []);

  const stopBatch = useCallback(() => {
    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
    }
    dispatch({ type: "SET_BATCH_PROGRESS", progress: null });
  }, []);

  /** Stops the batch and every row's search, so none asks for the model again. */
  const cancelAll = useCallback(() => {
    stopBatch();
    for (const controller of searchesRef.current.values()) controller.abort();
  }, [stopBatch]);

  useEffect(() => cancelAll, [cancelAll]);

  const dismissBatchNotice = useCallback(() => {
    dispatch({ type: "SET_BATCH_NOTICE", notice: null });
  }, []);

  /**
   * Searches YouTube Music for one unmatched row and runs deterministic rules
   * plus the optional local Laya model. Returns `{ ok, error }` so batch runs
   * can detect rate limits or repeated failures without losing individual row
   * candidates when only the local model fails. A cancelled search puts the
   * row back as it was and counts as no error.
   */
  const searchOne = useCallback(
    async (
      item: ReviewSong,
      options: {
        overrideQuery?: string;
        overrideKind?: CandidateKind;
        syncDraft?: boolean;
        signal?: AbortSignal;
      } = {},
    ): Promise<{ ok: boolean; error: unknown | null }> => {
      const id = item.song.id;
      const prevRow = rowsRef.current[id];
      const kind: CandidateKind = options.overrideKind ?? prevRow?.kind ?? "songs";
      const allowAutoFallback = options.overrideKind === undefined && kind === "songs";
      const query = (
        options.overrideQuery ??
        prevRow?.submittedQuery ??
        defaultSearchQuery(item.song)
      ).trim();
      if (!query || options.signal?.aborted) return { ok: true, error: null };

      const seq = (seqRef.current[id] ?? 0) + 1;
      seqRef.current[id] = seq;
      searchesRef.current.get(id)?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      searchesRef.current.set(id, controller);
      const isStale = () => seqRef.current[id] !== seq || signal.aborted;
      signal.addEventListener("abort", () => {
        if (seqRef.current[id] === seq) dispatch({ type: "SEARCH_CANCELLED", id, seq });
      });
      const onBatchAbort = () => controller.abort();
      options.signal?.addEventListener("abort", onBatchAbort, { once: true });

      dispatch({
        type: "SEARCH_START",
        id,
        seq,
        submittedQuery: query,
        syncDraft: Boolean(options.syncDraft),
        kind,
      });

      try {
        const videoId = videoIdFromTrackId(heardTrack(item.song).id);
        const cachedInfo = sourceInfoRef.current[id];
        const signedOutInfo = !useCounterpartRef.current;
        const needInfo =
          videoId !== null && (!cachedInfo || (!signedOutInfo && cachedInfo.counterpart === null));

        const [res, fetchedTrack] = await Promise.all([
          engine.search(query, { signedOut: true, filter: kind }),
          needInfo
            ? engine.trackInfo(videoId, { signedOut: signedOutInfo }).catch(nullUnlessRateLimited)
            : Promise.resolve(null),
        ]);
        if (isStale()) return { ok: true, error: null };

        let info = cachedInfo ?? null;
        if (fetchedTrack) {
          info = {
            durationMs: fetchedTrack.durationMs ?? cachedInfo?.durationMs ?? null,
            counterpart: fetchedTrack.counterpart ?? cachedInfo?.counterpart ?? null,
          };
          dispatch({ type: "SET_SOURCE_INFO", id, info });
        }

        const effectiveDurationMs = item.song.durationMs ?? info?.durationMs ?? null;
        const scoreCandidates = async (
          list: Track[],
          selfMatch: Track | null,
          searchKind: CandidateKind,
        ): Promise<{
          pick: MatcherPick | null;
          scoresById: Record<string, number | null>;
          modelError: string | null;
        }> => {
          const scoresById: Record<string, number | null> = {};
          const skipPick = searchKind === "videos" && selfMatch !== null;
          if (skipPick || list.length === 0) {
            return { pick: null, scoresById, modelError: null };
          }
          // Send candidates in YouTube relevance order. Rust checks all supplied
          // candidates with deterministic rules and scores the top
          // `maxModelCandidates` (6) with Laya, returning `null` for unscored tail.
          const windowList = list.slice(0, RULE_CANDIDATE_WINDOW);
          try {
            const pick = await matcherPick(
              {
                title: item.song.title,
                artist: item.song.artists[0]?.name ?? "",
                durationMs: effectiveDurationMs,
                candidateKind: searchKind,
                counterpart: info?.counterpart ?? null,
              },
              windowList.map((c) => ({
                id: c.id,
                title: c.title,
                artists: c.artists.map((a) => a.name),
                durationMs: c.durationMs,
                album: c.album,
                libraryStatus: libraryStatusOf(c, lookupRef.current) ?? "none",
              })),
            );
            windowList.forEach((cand, idx) => {
              scoresById[cand.id] = pick.scores[idx] ?? null;
            });
            return { pick, scoresById, modelError: null };
          } catch (err) {
            // Keep search candidates visible for manual linking if the local model fails.
            return {
              pick: null,
              scoresById,
              modelError: err instanceof Error ? err.message : String(err),
            };
          }
        };

        const primary = songCandidatesFrom(res.results, id);
        const primaryScored = await scoreCandidates(primary.candidates, primary.selfMatch, kind);
        if (isStale()) return { ok: true, error: null };

        let finalKind: CandidateKind = kind;
        let finalCandidates = primary.candidates;
        let finalSelfMatch = primary.selfMatch;
        let finalMore = res.more;
        let finalPick = primaryScored.pick;
        let finalScores = primaryScored.scoresById;
        let finalModelError = primaryScored.modelError;
        let fellBackToVideos = false;

        if (allowAutoFallback && needsVideoFallback(primaryScored.pick, primary.selfMatch)) {
          const videoRes = await engine
            .search(query, { signedOut: true, filter: "videos" })
            .catch(nullUnlessRateLimited);
          if (isStale()) return { ok: true, error: null };
          if (videoRes) {
            const videoExtracted = songCandidatesFrom(videoRes.results, id);
            const videoScored = await scoreCandidates(
              videoExtracted.candidates,
              videoExtracted.selfMatch,
              "videos",
            );
            if (isStale()) return { ok: true, error: null };
            const topSongModelScore = Math.max(
              0,
              ...(primaryScored.pick?.scores ?? []).map((s) => s ?? 0),
            );
            const songHasLibraryHit = primary.candidates.some((c) => {
              const st = libraryStatusOf(c, lookupRef.current);
              return st === "liked" || st === "library";
            });
            const songHasPlausibleCandidate = topSongModelScore >= 0.45 || songHasLibraryHit;
            if (
              shouldPreferVideos(
                primaryScored.pick,
                primary.selfMatch,
                videoScored.pick,
                videoExtracted.selfMatch,
                songHasPlausibleCandidate,
              )
            ) {
              finalKind = "videos";
              finalCandidates = videoExtracted.candidates;
              finalSelfMatch = videoExtracted.selfMatch;
              finalMore = videoRes.more;
              finalPick = videoScored.pick;
              finalScores = videoScored.scoresById;
              finalModelError = videoScored.modelError ?? finalModelError;
              fellBackToVideos = true;
            }
          }
        }

        if (isStale()) return { ok: true, error: null };
        dispatch({
          type: "SEARCH_DONE",
          id,
          seq,
          kind: finalKind,
          fellBackToVideos,
          candidates: finalCandidates,
          more: finalMore,
          selfMatch: finalSelfMatch,
          pick: finalPick,
          scoresById: finalScores,
          modelError: finalModelError,
        });
        return { ok: true, error: null };
      } catch (err) {
        if (isStale()) return { ok: true, error: null };
        const info = parseRateLimitError(err);
        dispatch({ type: "SEARCH_ERROR", id, seq, error: info.message });
        return { ok: false, error: err };
      } finally {
        options.signal?.removeEventListener("abort", onBatchAbort);
        if (searchesRef.current.get(id) === controller) searchesRef.current.delete(id);
      }
    },
    [lookupRef],
  );

  const loadMoreCandidates = useCallback(async (sourceId: string) => {
    const current = rowsRef.current[sourceId];
    if (!current || current.loading || current.loadingMore) return;

    if (current.candidates.length > current.visibleCount) {
      dispatch({ type: "SHOW_MORE_LOCAL", id: sourceId });
      return;
    }

    if (current.more === null) return;
    const handle = current.more;
    const seq = current.seq;
    dispatch({ type: "LOAD_MORE_START", id: sourceId, seq });

    try {
      const res = await engine.searchMore(handle);
      if (seqRef.current[sourceId] !== seq) return;
      const seen = new Set(rowsRef.current[sourceId]?.candidates.map((c) => c.id) ?? []);
      const { candidates: added, selfMatch } = songCandidatesFrom(res.results, sourceId, seen);
      dispatch({
        type: "LOAD_MORE_DONE",
        id: sourceId,
        seq,
        added,
        more: res.more,
        selfMatch,
      });
    } catch (err) {
      if (seqRef.current[sourceId] !== seq) return;
      const { message } = parseRateLimitError(err);
      const expired = /\bexpired\b/i.test(message);
      dispatch({
        type: "LOAD_MORE_ERROR",
        id: sourceId,
        seq,
        expired,
        error: expired
          ? "Search session expired. Click Search again to load more results."
          : `Could not load more results: ${message}`,
      });
    }
  }, []);

  const runBatch = useCallback(
    async (items: readonly ReviewSong[], limit: number) => {
      // Cancel any earlier batch run cleanly with its own AbortController.
      batchAbortRef.current?.abort();
      const isPending = ({ song }: ReviewSong) =>
        !resolvedIdsRef.current.has(song.id) && needsSearch(rowsRef.current[song.id]);
      // Rows that failed before go last, so they cannot hold up the rest.
      const batch = items
        .filter(isPending)
        .sort((a, b) => Number(a.song.id in rowsRef.current) - Number(b.song.id in rowsRef.current))
        .slice(0, limit);
      if (batch.length === 0) return;

      const controller = new AbortController();
      const { signal } = controller;
      batchAbortRef.current = controller;

      let cursor = 0;
      let done = 0;
      let consecutiveErrors = 0;
      let nextPacedAt = 0;

      dispatch({ type: "SET_BATCH_NOTICE", notice: null });
      dispatch({ type: "SET_BATCH_PROGRESS", progress: { done: 0, total: batch.length } });

      const advance = () => {
        done += 1;
        if (signal.aborted || batchAbortRef.current !== controller) return;
        dispatch({ type: "SET_BATCH_PROGRESS", progress: { done, total: batch.length } });
      };

      const worker = async () => {
        while (!signal.aborted) {
          const idx = cursor++;
          if (idx >= batch.length) return;
          const item = batch[idx]!;
          // Skip rows that the user already started searching or resolved.
          if (!isPending(item)) {
            advance();
            continue;
          }

          // Small batches (<= 10) run with zero artificial delay; larger batches
          // gently space out starts after the first 10 items to avoid throttling.
          if (idx >= PACE_AFTER_ITEMS) {
            const now = Date.now();
            const scheduled = Math.max(now, nextPacedAt);
            nextPacedAt = scheduled + PACE_DELAY_MS;
            await abortableSleep(scheduled - now, signal);
            if (signal.aborted) return;
            if (!isPending(item)) {
              advance();
              continue;
            }
          }

          const result = await searchOne(item, { signal });
          if (signal.aborted || batchAbortRef.current !== controller) return;

          if (!result.ok && result.error !== null) {
            const rl = parseRateLimitError(result.error);
            if (rl.isRateLimit) {
              dispatch({ type: "SET_BATCH_NOTICE", notice: rl.message });
              controller.abort();
              return;
            }
            consecutiveErrors += 1;
            if (consecutiveErrors >= MAX_CONSECUTIVE_BATCH_ERRORS) {
              dispatch({
                type: "SET_BATCH_NOTICE",
                notice: `Stopped batch after ${MAX_CONSECUTIVE_BATCH_ERRORS} consecutive search errors. Try again later.`,
              });
              controller.abort();
              return;
            }
          } else {
            consecutiveErrors = 0;
          }

          advance();
        }
      };

      try {
        const count = Math.min(BATCH_CONCURRENCY, batch.length);
        await Promise.all(Array.from({ length: count }, () => worker()));
      } finally {
        if (batchAbortRef.current === controller) {
          batchAbortRef.current = null;
          dispatch({ type: "SET_BATCH_PROGRESS", progress: null });
        }
      }
    },
    [searchOne],
  );

  return {
    rows: state.rows,
    sourceInfo: state.sourceInfo,
    batchProgress: state.batchProgress,
    batchNotice: state.batchNotice,
    setDraftQuery,
    clearRow,
    searchOne,
    loadMoreCandidates,
    runBatch,
    stopBatch,
    cancelAll,
    syncUnmatched,
    dismissBatchNotice,
  };
}
