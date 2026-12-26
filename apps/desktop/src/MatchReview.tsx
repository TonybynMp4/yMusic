import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconRefresh, IconSearch, IconSparkles, IconX } from "@tabler/icons-react";
import type { AudioQuality, Track } from "@ymusic/core";
import {
  historyLinkSong,
  historyRestoreDismissed,
  historyReviewSongs,
  historyUnlinkSong,
  isTauri,
  matcherCancelDownload,
  matcherDownload,
  matcherRemove,
  matcherStatus,
  matcherUnload,
  type CandidateKind,
  type LinkBy,
  type ReviewSong,
} from "@ymusic/ipc";

import { IconButton } from "@/components/IconButton";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import {
  groupPreview,
  LinkedGroupCard,
  UnmatchedRow,
  unmatchedPreview,
} from "./match/MatchRows.tsx";
import { ModelPanel } from "./match/ModelPanel.tsx";
import { useAudioPreview } from "./match/useAudioPreview.ts";
import { useLibraryLookup } from "./match/useLibraryLookup.ts";
import { BATCH_CONCURRENCY, needsSearch, useMatchSearch } from "./match/useMatchSearch.ts";
import { groupMatches, reviewMatches } from "./matchReview.ts";
import { queryClient } from "./query.ts";

const PAGE_SIZE = 50;

const BATCH_SIZES = [
  { value: "10", label: "10" },
  { value: "25", label: "25" },
  { value: "50", label: "50" },
  { value: "all", label: "All" },
] as const;

type BatchSize = (typeof BATCH_SIZES)[number]["value"];

const BATCH_SIZE_KEY = "ymusic.match-batch-size";

function readBatchSize(): BatchSize {
  const saved = localStorage.getItem(BATCH_SIZE_KEY);
  return BATCH_SIZES.find((option) => option.value === saved)?.value ?? "10";
}

/**
 * Manual and optional model-assisted song matching for Recap.
 *
 * Unmatched videos and local files can be searched on YouTube Music with an
 * editable query, prioritized by the user's library, previewed inline, and
 * linked by hand or pre-scored locally with the optional Laya Multilingual
 * ONNX model. Nothing merges until the listener confirms.
 */
export function MatchReviewDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: string | null;
  audioQuality: AudioQuality;
  volume: number | null;
  matchWithAccount: boolean;
  onMatchWithAccount: (next: boolean) => void;
  actions: BrowseActions;
}) {
  const { open, onOpenChange, account, audioQuality, volume, actions } = props;
  const [tab, setTab] = useState<"unmatched" | "linked">("unmatched");
  const [filter, setFilter] = useState("");
  const [visibleUnmatched, setVisibleUnmatched] = useState(PAGE_SIZE);
  const [visibleLinked, setVisibleLinked] = useState(PAGE_SIZE);
  const [batchSize, setBatchSize] = useState(readBatchSize);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [restoring, setRestoring] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  const {
    lookup,
    loading: libraryLoading,
    partialError: libraryPartialError,
    retryLiked,
  } = useLibraryLookup(account, open);
  const lookupRef = useRef(lookup);
  useEffect(() => {
    lookupRef.current = lookup;
  }, [lookup]);

  const preview = useAudioPreview(audioQuality, volume, actions);
  const search = useMatchSearch(lookupRef, account !== null && props.matchWithAccount);

  const review = useQuery({
    queryKey: ["match-review"],
    queryFn: historyReviewSongs,
    enabled: isTauri && open,
    staleTime: 0,
  });

  const model = useQuery({
    queryKey: ["matcher-status"],
    queryFn: matcherStatus,
    enabled: isTauri && open,
    refetchInterval: (query) => (query.state.data?.downloading ? 400 : false),
    staleTime: 0,
  });

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["match-review"] }),
      queryClient.invalidateQueries({ queryKey: ["match-review-count"] }),
      queryClient.invalidateQueries({ queryKey: ["recap"] }),
    ]);
  }, []);

  const { stop: stopPreview, toggle: togglePreview } = preview;
  const {
    stopBatch,
    clearRow,
    searchOne,
    setDraftQuery,
    loadMoreCandidates,
    runBatch,
    cancelAll,
    syncUnmatched,
    dismissBatchNotice,
  } = search;

  const unmatched = review.data?.unmatched;
  useEffect(() => {
    if (unmatched) syncUnmatched(unmatched);
  }, [unmatched, syncUnmatched]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        stopPreview();
        // Before the unload, or a search still running would load the model again.
        cancelAll();
        setVisibleUnmatched(PAGE_SIZE);
        setVisibleLinked(PAGE_SIZE);
        setActionError(null);
        if (isTauri) void matcherUnload().catch(() => {});
      }
      onOpenChange(nextOpen);
    },
    [cancelAll, onOpenChange, stopPreview],
  );

  // `actions` is new on every render of the player, and the rows are memoized
  // on `navigateTo`.
  const openViewRef = useRef(actions.onOpen);
  useEffect(() => {
    openViewRef.current = actions.onOpen;
  }, [actions.onOpen]);

  const navigateTo = useCallback(
    (view: { kind: "album" | "artist"; id: string }) => {
      handleOpenChange(false);
      openViewRef.current(view);
    },
    [handleOpenChange],
  );

  const setRowBusy = useCallback((id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const handleDownloadModel = useCallback(async () => {
    setModelError(null);
    try {
      const promise = matcherDownload();
      window.setTimeout(
        () => void queryClient.invalidateQueries({ queryKey: ["matcher-status"] }),
        150,
      );
      await promise;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes("cancelled")) setModelError(msg);
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["matcher-status"] });
    }
  }, []);

  const handleCancelDownload = useCallback(async () => {
    try {
      await matcherCancelDownload();
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["matcher-status"] });
    }
  }, []);

  const handleRemoveModel = useCallback(async () => {
    setModelError(null);
    try {
      await matcherRemove();
      await queryClient.invalidateQueries({ queryKey: ["matcher-status"] });
    } catch (err) {
      setModelError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleConfirm = useCallback(
    async (sourceId: string, candidate: Track, by: LinkBy) => {
      setActionError(null);
      setRowBusy(sourceId, true);
      try {
        await historyLinkSong(sourceId, candidate, by);
        clearRow(sourceId);
        await refresh();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setRowBusy(sourceId, false);
      }
    },
    [clearRow, refresh, setRowBusy],
  );

  const handleDismissOrUnlink = useCallback(
    async (trackId: string) => {
      setActionError(null);
      setRowBusy(trackId, true);
      try {
        await historyUnlinkSong(trackId);
        clearRow(trackId);
        await refresh();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setRowBusy(trackId, false);
      }
    },
    [clearRow, refresh, setRowBusy],
  );

  const handleRestoreDismissed = useCallback(async () => {
    setActionError(null);
    setRestoring(true);
    try {
      await historyRestoreDismissed();
      await refresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoring(false);
    }
  }, [refresh]);

  const handleRowSearch = useCallback(
    (
      item: ReviewSong,
      options?: { overrideQuery?: string; overrideKind?: CandidateKind; syncDraft?: boolean },
    ) => {
      void searchOne(item, options);
    },
    [searchOne],
  );

  const handleLoadMore = useCallback(
    (sourceId: string) => {
      void loadMoreCandidates(sourceId);
    },
    [loadMoreCandidates],
  );

  const handleTogglePreview = useCallback(
    (track: Track) => {
      void togglePreview(track);
    },
    [togglePreview],
  );

  const handleConfirmSync = useCallback(
    (sourceId: string, candidate: Track, by: LinkBy) => {
      void handleConfirm(sourceId, candidate, by);
    },
    [handleConfirm],
  );

  const handleDismissSync = useCallback(
    (trackId: string) => {
      void handleDismissOrUnlink(trackId);
    },
    [handleDismissOrUnlink],
  );

  const needle = filter.trim().toLowerCase();
  const unmatchedAll = useMemo(() => unmatched ?? [], [unmatched]);
  const linkedAll = useMemo(() => review.data?.linked ?? [], [review.data?.linked]);
  const totalLinkedVersions = useMemo(
    () => linkedAll.reduce((sum, g) => sum + g.versions.length, 0),
    [linkedAll],
  );

  const filteredUnmatched = useMemo(
    () => unmatchedAll.filter((item) => reviewMatches(item, needle)),
    [unmatchedAll, needle],
  );
  const filteredLinked = useMemo(
    () => linkedAll.filter((group) => groupMatches(group, needle)),
    [linkedAll, needle],
  );

  const dismissed = review.data?.dismissed ?? 0;
  const modelStatus = model.data;
  const unsearchedCount = filteredUnmatched.filter((item) =>
    needsSearch(search.rows[item.song.id]),
  ).length;
  const nextBatchSize =
    batchSize === "all" ? unsearchedCount : Math.min(Number(batchSize), unsearchedCount);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-3xl flex-col gap-3 overflow-hidden p-6">
        <DialogHeader className="flex flex-row items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <DialogTitle>Match songs</DialogTitle>
            <DialogDescription>
              Link music videos and local files to their album songs on YouTube Music. Nothing
              merges until you confirm.
            </DialogDescription>
          </div>
          <DialogClose
            render={
              <Button variant="ghost" size="icon-sm" aria-label="Close">
                <IconX />
              </Button>
            }
          />
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-pressed={tab === "unmatched"}
              onClick={() => setTab("unmatched")}
              className={cn(
                "h-8 rounded-lg px-3 text-sm transition-colors",
                tab === "unmatched"
                  ? "bg-foreground text-background"
                  : "bg-secondary text-foreground hover:bg-accent",
              )}
            >
              Unmatched ({unmatchedAll.length})
            </button>
            <button
              type="button"
              aria-pressed={tab === "linked"}
              onClick={() => setTab("linked")}
              className={cn(
                "h-8 rounded-lg px-3 text-sm transition-colors",
                tab === "linked"
                  ? "bg-foreground text-background"
                  : "bg-secondary text-foreground hover:bg-accent",
              )}
            >
              Linked ({linkedAll.length} {linkedAll.length === 1 ? "song" : "songs"} ·{" "}
              {totalLinkedVersions} {totalLinkedVersions === 1 ? "version" : "versions"})
            </button>
          </div>
          {dismissed > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={restoring}
              onClick={() => void handleRestoreDismissed()}
            >
              <IconRefresh />
              Restore {dismissed} kept separate
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-48 flex-1 items-center gap-1.5">
            <Input
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setVisibleUnmatched(PAGE_SIZE);
                setVisibleLinked(PAGE_SIZE);
              }}
              placeholder={
                tab === "unmatched"
                  ? "Filter unmatched videos by title, artist or id..."
                  : "Filter linked groups by song, artist, album or id..."
              }
              className="h-8 text-sm"
            />
            {filter && (
              <IconButton label="Clear filter" size="icon-xs" onClick={() => setFilter("")}>
                <IconX size={14} />
              </IconButton>
            )}
          </div>
          {tab === "unmatched" && (unsearchedCount > 0 || search.batchProgress !== null) && (
            <div className="flex shrink-0 items-center gap-1.5">
              {search.batchProgress === null && (
                <Select
                  items={[...BATCH_SIZES]}
                  value={batchSize}
                  onValueChange={(value) => {
                    if (value === null) return;
                    setBatchSize(value);
                    localStorage.setItem(BATCH_SIZE_KEY, value);
                  }}
                >
                  <SelectTrigger aria-label="Batch size" className="h-8 w-[4.5rem] px-2 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BATCH_SIZES.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="sm"
                      variant={modelStatus?.installed ? "default" : "secondary"}
                      disabled={search.batchProgress !== null}
                      onClick={() =>
                        void runBatch(
                          filteredUnmatched,
                          batchSize === "all" ? filteredUnmatched.length : Number(batchSize),
                        )
                      }
                    >
                      {search.batchProgress ? (
                        <Spinner className="size-3.5" />
                      ) : modelStatus?.installed ? (
                        <IconSparkles />
                      ) : (
                        <IconSearch />
                      )}
                      {search.batchProgress
                        ? `${modelStatus?.installed ? "Suggesting" : "Looking up"} ${search.batchProgress.done}/${search.batchProgress.total}`
                        : modelStatus?.installed
                          ? batchSize === "all"
                            ? `Auto-suggest all ${nextBatchSize}`
                            : `Auto-suggest next ${nextBatchSize}`
                          : batchSize === "all"
                            ? `Look up all ${nextBatchSize}`
                            : `Look up next ${nextBatchSize}`}
                    </Button>
                  }
                />
                <TooltipContent>
                  {modelStatus?.installed
                    ? `Runs up to ${BATCH_CONCURRENCY} signed-out YouTube Music searches in parallel (paced gently past 10 items) and scores them locally.`
                    : `Runs up to ${BATCH_CONCURRENCY} signed-out YouTube Music searches in parallel (paced gently past 10 items).`}
                </TooltipContent>
              </Tooltip>
              {search.batchProgress !== null && (
                <Button size="sm" variant="ghost" onClick={stopBatch}>
                  Stop
                </Button>
              )}
            </div>
          )}
        </div>

        {tab === "unmatched" && (
          <ModelPanel
            modelStatus={modelStatus}
            modelError={modelError}
            batchRunning={search.batchProgress !== null}
            signedIn={account !== null}
            useAccountCounterpart={props.matchWithAccount}
            onToggleAccountCounterpart={props.onMatchWithAccount}
            onDownload={() => void handleDownloadModel()}
            onCancelDownload={() => void handleCancelDownload()}
            onRemove={() => void handleRemoveModel()}
          />
        )}

        {tab === "linked" && (
          <p className="rounded-lg bg-secondary/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            Plays across different YouTube ids and local files for the same recording are rolled
            into one song here. YouTube Music often creates a separate id for each release of a song
            (single, EP, album, or reissue) and another for its music video.
          </p>
        )}

        {actionError && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            <span>Action failed: {actionError}</span>
            <IconButton label="Dismiss error" size="icon-xs" onClick={() => setActionError(null)}>
              <IconX size={14} />
            </IconButton>
          </div>
        )}

        {preview.error && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            <span>{preview.error}</span>
            <IconButton label="Dismiss preview error" size="icon-xs" onClick={preview.clearError}>
              <IconX size={14} />
            </IconButton>
          </div>
        )}

        {search.batchNotice && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            <span>{search.batchNotice}</span>
            <IconButton label="Dismiss notice" size="icon-xs" onClick={dismissBatchNotice}>
              <IconX size={14} />
            </IconButton>
          </div>
        )}

        {tab === "unmatched" && account !== null && libraryLoading && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Spinner className="size-3" />
            Loading your YouTube Music library and likes to prioritize matches...
          </p>
        )}

        {tab === "unmatched" && libraryPartialError && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{libraryPartialError}</span>
            <button
              type="button"
              className="font-medium text-foreground underline underline-offset-2"
              onClick={retryLiked}
            >
              Retry
            </button>
          </p>
        )}

        <ScrollArea className="min-h-0 flex-1 pr-2">
          {review.isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Spinner className="size-5" />
            </div>
          ) : review.isError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-sm text-destructive">
              <p>Could not load songs to match.</p>
              <Button size="sm" variant="outline" onClick={() => void review.refetch()}>
                Try again
              </Button>
            </div>
          ) : tab === "unmatched" ? (
            filteredUnmatched.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {needle
                  ? "No unmatched songs match this filter."
                  : "No unmatched videos or local files in your listening history."}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <ul className="flex flex-col gap-3">
                  {filteredUnmatched.slice(0, visibleUnmatched).map((item) => (
                    <UnmatchedRow
                      key={item.song.id}
                      item={item}
                      state={search.rows[item.song.id]}
                      sourceInfo={search.sourceInfo[item.song.id]}
                      isBusy={busyIds.has(item.song.id)}
                      modelInstalled={Boolean(modelStatus?.installed)}
                      lookup={lookup}
                      previewPlayingId={unmatchedPreview(
                        preview.playingId,
                        item,
                        search.rows[item.song.id],
                      )}
                      previewLoadingId={unmatchedPreview(
                        preview.loadingId,
                        item,
                        search.rows[item.song.id],
                      )}
                      onTogglePreview={handleTogglePreview}
                      onSetDraft={setDraftQuery}
                      onSearch={handleRowSearch}
                      onLoadMore={handleLoadMore}
                      onConfirm={handleConfirmSync}
                      onDismiss={handleDismissSync}
                      onNavigate={navigateTo}
                    />
                  ))}
                </ul>
                {filteredUnmatched.length > visibleUnmatched && (
                  <div className="flex justify-center pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setVisibleUnmatched((n) => n + PAGE_SIZE)}
                    >
                      Show more ({filteredUnmatched.length - visibleUnmatched} remaining)
                    </Button>
                  </div>
                )}
              </div>
            )
          ) : filteredLinked.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {needle ? "No linked groups match this filter." : "No linked song versions yet."}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <ul className="flex flex-col gap-3">
                {filteredLinked.slice(0, visibleLinked).map((group) => (
                  <LinkedGroupCard
                    key={group.target.id}
                    group={group}
                    isBusy={group.versions.some((ver) => busyIds.has(ver.song.id))}
                    previewPlayingId={groupPreview(preview.playingId, group)}
                    previewLoadingId={groupPreview(preview.loadingId, group)}
                    onTogglePreview={handleTogglePreview}
                    onUnlink={handleDismissSync}
                    onNavigate={navigateTo}
                  />
                ))}
              </ul>
              {filteredLinked.length > visibleLinked && (
                <div className="flex justify-center pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setVisibleLinked((n) => n + PAGE_SIZE)}
                  >
                    Show more ({filteredLinked.length - visibleLinked} remaining)
                  </Button>
                </div>
              )}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
