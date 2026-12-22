import { memo, useMemo } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  IconArrowBackUp,
  IconCheck,
  IconCircleDashed,
  IconExternalLink,
  IconLibrary,
  IconLink,
  IconLinkOff,
  IconMusic,
  IconPlayerPlayFilled,
  IconPlayerStopFilled,
  IconSearch,
  IconThumbUpFilled,
} from "@tabler/icons-react";
import { sourceOf, type Thumbnail, type Track, type TrackId } from "@ymusic/core";
import {
  heardTrack,
  type CandidateKind,
  type HeardArtist,
  type LinkBy,
  type LinkedGroup,
  type MatcherPick,
  type ReviewSong,
} from "@ymusic/ipc";

import { Art } from "@/components/Art";
import { IconButton } from "@/components/IconButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  defaultSearchQuery,
  groupBreakdown,
  libraryStatusOf,
  linkByFor,
  linkReason,
  linkSourceInfo,
  prioritizeCandidates,
  songThumbnails,
  youtubeWatchUrl,
  type LibraryLookup,
  type LibraryStatus,
} from "../matchReview.ts";
import { formatListens } from "../recap.ts";
import { CANDIDATES_STEP, type RowSearch, type SourceInfo } from "./useMatchSearch.ts";

function formatClock(ms: number | null): string {
  if (ms === null || ms <= 0) return "";
  const secs = Math.round(ms / 1000);
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "song":
      return "Song";
    case "local":
      return "Local file";
    default:
      return "Video";
  }
}

function shortId(trackId: string): string {
  return trackId.replace(/^yt:/, "");
}

function PreviewArt(props: {
  thumbnails: readonly Thumbnail[];
  size: "sm" | "md";
  isLocal: boolean;
  playing: boolean;
  loading: boolean;
  onToggle: () => void;
}) {
  const px = props.size === "md" ? 40 : 32;
  const iconSize = props.size === "md" ? 18 : 14;
  const active = props.playing || props.loading;
  const label = props.isLocal
    ? "Play in player"
    : props.playing
      ? "Stop preview"
      : "Preview 25s clip";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={props.playing}
            onClick={props.onToggle}
            className={cn(
              "group/art relative shrink-0 overflow-hidden rounded outline-none focus-visible:ring-2 focus-visible:ring-ring",
              props.size === "md" ? "size-10" : "size-8",
            )}
          >
            <Art
              thumbnails={props.thumbnails}
              width={px}
              className="size-full object-cover"
              fallback={<IconMusic size={iconSize} stroke={1.5} />}
            />
            <span
              className={cn(
                "absolute inset-0 flex items-center justify-center bg-black/55 text-white transition-opacity",
                active
                  ? "opacity-100"
                  : "opacity-0 group-hover/row:opacity-100 group-focus-visible/art:opacity-100",
              )}
            >
              {props.loading ? (
                <Spinner className={props.size === "md" ? "size-4" : "size-3.5"} />
              ) : props.playing ? (
                <IconPlayerStopFilled size={iconSize} />
              ) : (
                <IconPlayerPlayFilled size={iconSize} />
              )}
            </span>
          </button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function LibraryStatusIcon(props: { status: LibraryStatus | null; loading: boolean }) {
  if (props.status === null) return null;
  let icon = <IconCircleDashed size={14} className="shrink-0 text-muted-foreground/60" />;
  let label = props.loading ? "Checking your library..." : "Not in your library";
  if (props.status === "liked") {
    icon = <IconThumbUpFilled size={14} className="shrink-0 text-primary" />;
    label = "Liked on YouTube Music";
  } else if (props.status === "library") {
    icon = <IconLibrary size={14} className="shrink-0 text-foreground" />;
    label = "In your YouTube Music library";
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={label}
            className="inline-flex shrink-0 items-center rounded p-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {icon}
          </span>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ArtistLinks(props: {
  artists: readonly HeardArtist[];
  onOpenArtist: (channelId: string) => void;
}) {
  if (props.artists.length === 0) return <span>Unknown artist</span>;
  return (
    <>
      {props.artists.map((artist, index) => (
        <span key={`${artist.channelId ?? artist.name}-${index}`}>
          {index > 0 && ", "}
          {artist.channelId ? (
            <button
              type="button"
              className="underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => props.onOpenArtist(artist.channelId!)}
            >
              {artist.name}
            </button>
          ) : (
            artist.name
          )}
        </span>
      ))}
    </>
  );
}

function SearchResultsSkeleton() {
  return (
    <div aria-busy aria-label="Searching YouTube Music" className="flex flex-col gap-1.5 pl-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-2 rounded-md px-2 py-1.5">
          <Skeleton className="size-8 shrink-0 rounded" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-3/5" />
          </div>
          <Skeleton className="h-6 w-14 shrink-0 rounded-md" />
        </div>
      ))}
    </div>
  );
}

function pickBadge(pick: MatcherPick, score: number | null): { text: string; tooltip: string } {
  switch (pick.reason) {
    case "youtube":
      return {
        text: "YouTube match",
        tooltip: "Named by YouTube Music as this track's official counterpart.",
      };
    case "rule":
      return {
        text: "Title match",
        tooltip: "Matched automatically by artist, normalized title, and duration.",
      };
    case "typo":
      return {
        text: "Close title match",
        tooltip: "Matched by artist, duration, and a 1-letter spelling difference.",
      };
    default:
      return {
        text: `Model guess · ${Math.round((score ?? pick.confidence ?? 0) * 100)}%`,
        tooltip: "Suggested by the on-device Laya model when title rules did not match.",
      };
  }
}

/**
 * `id` if it is one of a card's own tracks, else null. The cards are memoized,
 * so a preview only draws the card it is in again.
 */
function ownPreview(id: TrackId | null, isOwn: (id: TrackId) => boolean): TrackId | null {
  return id !== null && isOwn(id) ? id : null;
}

export function unmatchedPreview(
  id: TrackId | null,
  item: ReviewSong,
  state: RowSearch | undefined,
): TrackId | null {
  return ownPreview(
    id,
    (own) =>
      own === item.song.id ||
      own === state?.selfMatch?.id ||
      Boolean(state?.candidates.some((cand) => cand.id === own)),
  );
}

export function groupPreview(id: TrackId | null, group: LinkedGroup): TrackId | null {
  return ownPreview(
    id,
    (own) => own === group.target.id || group.versions.some((ver) => ver.song.id === own),
  );
}

const CandidateRow = memo(function CandidateRow(props: {
  sourceId: string;
  cand: Track;
  suggested: boolean;
  pick: MatcherPick | null;
  score: number | null;
  status: LibraryStatus | null;
  libraryLoading: boolean;
  previewing: boolean;
  previewLoading: boolean;
  isBusy: boolean;
  onTogglePreview: (track: Track) => void;
  onConfirm: (sourceId: string, candidate: Track, by: LinkBy) => void;
  onNavigate: (view: { kind: "album" | "artist"; id: string }) => void;
}) {
  const { cand, suggested, pick, score } = props;
  const candWatchUrl = youtubeWatchUrl(cand.id);
  const badge = suggested && pick ? pickBadge(pick, score) : null;

  return (
    <div
      className={cn(
        "group/row flex items-center gap-2 rounded-md px-2 py-1.5",
        suggested ? "bg-primary/10 ring-1 ring-primary/40" : "hover:bg-accent/60",
      )}
    >
      <PreviewArt
        thumbnails={cand.thumbnails}
        size="sm"
        isLocal={sourceOf(cand.id) === "local"}
        playing={props.previewing}
        loading={props.previewLoading}
        onToggle={() => props.onTogglePreview(cand)}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-1.5">
          <span className="mt-0.5 shrink-0 empty:hidden">
            <LibraryStatusIcon status={props.status} loading={props.libraryLoading} />
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="text-sm leading-snug break-words">{cand.title}</span>
            {badge && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="shrink-0 rounded bg-primary/20 px-1.5 py-0.5 text-[11px] font-medium text-primary tabular-nums">
                      {badge.text}
                    </span>
                  }
                />
                <TooltipContent>{badge.tooltip}</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
        <p className="text-xs leading-snug break-words text-muted-foreground">
          <ArtistLinks
            artists={cand.artists}
            onOpenArtist={(id) => props.onNavigate({ kind: "artist", id })}
          />
          {cand.album && (
            <>
              {" · "}
              {cand.albumId ? (
                <button
                  type="button"
                  className="underline-offset-2 hover:text-foreground hover:underline"
                  onClick={() => props.onNavigate({ kind: "album", id: cand.albumId! })}
                >
                  {cand.album}
                </button>
              ) : (
                cand.album
              )}
            </>
          )}
          {cand.durationMs ? ` · ${formatClock(cand.durationMs)}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {candWatchUrl && (
          <IconButton
            label="Open on YouTube Music"
            size="icon-xs"
            onClick={() => void openUrl(candWatchUrl)}
          >
            <IconExternalLink size={14} />
          </IconButton>
        )}
        <Button
          size="xs"
          variant={suggested ? "default" : "outline"}
          disabled={props.isBusy}
          onClick={() => props.onConfirm(props.sourceId, cand, linkByFor(pick, cand.id))}
        >
          {suggested ? <IconCheck /> : <IconLink />}
          {suggested ? "Confirm" : "Link"}
        </Button>
      </div>
    </div>
  );
});

export const UnmatchedRow = memo(function UnmatchedRow(props: {
  item: ReviewSong;
  state: RowSearch | undefined;
  sourceInfo: SourceInfo | undefined;
  isBusy: boolean;
  modelInstalled: boolean;
  lookup: LibraryLookup;
  libraryLoading: boolean;
  /** The track of this card's own that is playing or loading, see `ownPreview`. */
  previewPlayingId: TrackId | null;
  previewLoadingId: TrackId | null;
  onTogglePreview: (track: Track) => void;
  onSetDraft: (id: string, draft: string) => void;
  onSearch: (
    item: ReviewSong,
    options?: { overrideQuery?: string; overrideKind?: CandidateKind; syncDraft?: boolean },
  ) => void;
  onLoadMore: (sourceId: string) => void;
  onConfirm: (sourceId: string, candidate: Track, by: LinkBy) => void;
  onDismiss: (trackId: string) => void;
  onNavigate: (view: { kind: "album" | "artist"; id: string }) => void;
}) {
  const { item, state, isBusy, lookup } = props;
  const pick = state?.pick ?? null;
  const defaultQuery = useMemo(() => defaultSearchQuery(item.song), [item.song]);
  const draftQuery = state?.draftQuery ?? defaultQuery;
  const queryModified = draftQuery.trim() !== defaultQuery.trim();
  const sourceTrack = useMemo(() => heardTrack(item.song), [item.song]);
  const sourceDurationMs = item.song.durationMs ?? props.sourceInfo?.durationMs ?? null;
  const sourceWatchUrl = youtubeWatchUrl(item.song.id);
  const sourcePreviewing = props.previewPlayingId === sourceTrack.id;
  const sourcePreviewLoading = props.previewLoadingId === sourceTrack.id;

  const prioritized = useMemo(
    () =>
      state
        ? prioritizeCandidates(
            state.candidates,
            lookup,
            `${item.song.title} ${state.submittedQuery}`,
            pick?.choiceId ?? null,
          )
        : [],
    [state, lookup, item.song.title, pick?.choiceId],
  );
  const shownCandidates = state ? prioritized.slice(0, state.visibleCount) : [];
  const hasMoreCandidates = Boolean(
    state && (prioritized.length > state.visibleCount || state.more !== null),
  );

  return (
    <li className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-background/40 p-3">
      <div className="group/row flex items-start gap-3">
        <PreviewArt
          thumbnails={songThumbnails(item.song)}
          size="md"
          isLocal={sourceOf(sourceTrack.id) === "local"}
          playing={sourcePreviewing}
          loading={sourcePreviewLoading}
          onToggle={() => props.onTogglePreview(sourceTrack)}
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-snug font-medium break-words">{item.song.title}</p>
          <p className="mt-0.5 text-xs leading-snug break-words text-muted-foreground">
            <ArtistLinks
              artists={item.song.artists}
              onOpenArtist={(id) => props.onNavigate({ kind: "artist", id })}
            />
            {sourceDurationMs ? ` · ${formatClock(sourceDurationMs)}` : ""}
            {` · ${kindLabel(item.kind)} · ${shortId(item.song.id)} · ${formatListens(item.listens)}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sourceWatchUrl && (
            <IconButton
              label="Open on YouTube Music"
              size="icon-xs"
              onClick={() => void openUrl(sourceWatchUrl)}
            >
              <IconExternalLink size={14} />
            </IconButton>
          )}
          {!state && (
            <Button
              size="sm"
              variant="secondary"
              disabled={isBusy}
              onClick={() => props.onSearch(item)}
            >
              <IconSearch />
              Search
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => props.onDismiss(item.song.id)}
                >
                  Keep separate
                </Button>
              }
            />
            <TooltipContent>
              Keep as its own standalone track (for video-only releases, live versions, or covers)
              and hide from Unmatched.
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      {state && (
        <form
          className="flex flex-wrap items-center gap-1.5 pl-2"
          onSubmit={(e) => {
            e.preventDefault();
            props.onSearch(item, { overrideQuery: draftQuery, overrideKind: state.kind });
          }}
        >
          <div className="flex shrink-0 items-center rounded-md bg-secondary p-0.5 text-[11px]">
            {(["songs", "videos"] as const).map((kind) => {
              const active = state.kind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={active}
                  disabled={state.loading || isBusy}
                  onClick={() => {
                    if (active) return;
                    props.onSearch(item, { overrideQuery: draftQuery, overrideKind: kind });
                  }}
                  className={cn(
                    "rounded px-2 py-0.5 capitalize transition-colors",
                    active
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {kind}
                </button>
              );
            })}
          </div>
          <Input
            value={draftQuery}
            onChange={(e) => props.onSetDraft(item.song.id, e.target.value)}
            placeholder={`Edit YouTube Music ${state.kind} search...`}
            className="h-7 min-w-40 flex-1 text-xs"
          />
          {queryModified && (
            <IconButton
              label="Reset to default search"
              size="icon-xs"
              disabled={state.loading || isBusy}
              onClick={() =>
                props.onSearch(item, {
                  overrideQuery: defaultQuery,
                  overrideKind: state.kind,
                  syncDraft: true,
                })
              }
            >
              <IconArrowBackUp size={14} />
            </IconButton>
          )}
          <Button type="submit" size="xs" variant="secondary" disabled={state.loading || isBusy}>
            {state.loading ? <Spinner className="size-3" /> : <IconSearch />}
            Search
          </Button>
        </form>
      )}

      {state?.loading && <SearchResultsSkeleton />}

      {state?.error && (
        <p className="pl-2 text-xs text-destructive">Search failed: {state.error}</p>
      )}

      {state && !state.loading && !state.error && (
        <div className="flex flex-col gap-1.5 pl-2">
          {state.modelError && (
            <p className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive">
              Local model error ({state.modelError}). Candidates are still shown below for manual
              linking.
            </p>
          )}
          {state.fellBackToVideos && (
            <p className="text-xs text-muted-foreground">
              No album song matched clearly; showing the match found in Videos instead.
            </p>
          )}
          {state.selfMatch && (
            <div className="group/row flex items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-2 py-1.5">
              <PreviewArt
                thumbnails={state.selfMatch.thumbnails}
                size="sm"
                isLocal={sourceOf(state.selfMatch.id) === "local"}
                playing={props.previewPlayingId === state.selfMatch.id}
                loading={props.previewLoadingId === state.selfMatch.id}
                onToggle={() => props.onTogglePreview(state.selfMatch!)}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm leading-snug break-words">{state.selfMatch.title}</span>
                  <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] text-foreground">
                    Same YouTube track
                  </span>
                </div>
                <p className="text-xs leading-snug break-words text-muted-foreground">
                  <ArtistLinks
                    artists={state.selfMatch.artists}
                    onOpenArtist={(id) => props.onNavigate({ kind: "artist", id })}
                  />
                  {state.selfMatch.album && ` · ${state.selfMatch.album}`}
                  {state.selfMatch.durationMs
                    ? ` · ${formatClock(state.selfMatch.durationMs)}`
                    : ""}
                </p>
              </div>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={isBusy}
                      onClick={() => props.onConfirm(item.song.id, state.selfMatch!, "user")}
                    >
                      <IconCheck />
                      Keep & update info
                    </Button>
                  }
                />
                <TooltipContent>
                  Saves YouTube Music's artist profile, title, and duration on this standalone track
                  and clears it from Unmatched.
                </TooltipContent>
              </Tooltip>
            </div>
          )}
          {pick && pick.choiceId === null && props.modelInstalled && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>
                {(() => {
                  const topScore = Math.max(0, ...pick.scores.map((s) => s ?? 0));
                  return topScore > 0
                    ? `No automatic match found (highest model score ${Math.round(topScore * 100)}%, below 65% threshold).`
                    : "No automatic match found.";
                })()}
              </span>
              {state.kind === "songs" && (
                <button
                  type="button"
                  className="font-medium text-foreground underline underline-offset-2"
                  onClick={() =>
                    props.onSearch(item, { overrideQuery: draftQuery, overrideKind: "videos" })
                  }
                >
                  Try Videos
                </button>
              )}
            </p>
          )}
          {shownCandidates.length === 0 ? (
            !state.selfMatch && (
              <p className="text-xs text-muted-foreground">
                No {state.kind} results found.
                {state.kind === "songs"
                  ? " Try switching to Videos for video-only releases, or edit the search query above."
                  : " Try editing the search query above."}
              </p>
            )
          ) : (
            <div
              className="flex max-h-80 flex-col gap-1 overflow-y-auto pr-1"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (
                  hasMoreCandidates &&
                  !state.loadingMore &&
                  // After a failure only the button tries again.
                  !state.moreError &&
                  el.scrollTop + el.clientHeight >= el.scrollHeight - 48
                ) {
                  props.onLoadMore(item.song.id);
                }
              }}
            >
              {shownCandidates.map((cand) => (
                <CandidateRow
                  key={cand.id}
                  sourceId={item.song.id}
                  cand={cand}
                  suggested={pick?.choiceId === cand.id}
                  pick={pick}
                  score={state.scoresById[cand.id] ?? null}
                  status={libraryStatusOf(cand, lookup)}
                  libraryLoading={props.libraryLoading}
                  previewing={props.previewPlayingId === cand.id}
                  previewLoading={props.previewLoadingId === cand.id}
                  isBusy={isBusy}
                  onTogglePreview={props.onTogglePreview}
                  onConfirm={props.onConfirm}
                  onNavigate={props.onNavigate}
                />
              ))}

              {hasMoreCandidates && (
                <div className="flex justify-center py-1.5">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={state.loadingMore}
                    onClick={() => props.onLoadMore(item.song.id)}
                  >
                    {state.loadingMore && <Spinner className="size-3" />}
                    {state.loadingMore ? "Loading more..." : `Load ${CANDIDATES_STEP} more results`}
                  </Button>
                </div>
              )}
              {state.moreError && (
                <p className="px-2 py-1 text-center text-[11px] text-muted-foreground">
                  {state.moreError}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
});

export const LinkedGroupCard = memo(function LinkedGroupCard(props: {
  group: LinkedGroup;
  isBusy: boolean;
  /** The track of this card's own that is playing or loading, see `ownPreview`. */
  previewPlayingId: TrackId | null;
  previewLoadingId: TrackId | null;
  onTogglePreview: (track: Track) => void;
  onUnlink: (trackId: string) => void;
  onNavigate: (view: { kind: "album" | "artist"; id: string }) => void;
}) {
  const { group } = props;
  const targetTrack = useMemo(() => heardTrack(group.target), [group.target]);
  const targetWatchUrl = youtubeWatchUrl(group.target.id);
  const targetPreviewing = props.previewPlayingId === targetTrack.id;
  const targetPreviewLoading = props.previewLoadingId === targetTrack.id;

  return (
    <li className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-background/40 p-3">
      <div className="group/row flex items-start gap-3">
        <PreviewArt
          thumbnails={songThumbnails(group.target)}
          size="md"
          isLocal={sourceOf(targetTrack.id) === "local"}
          playing={targetPreviewing}
          loading={targetPreviewLoading}
          onToggle={() => props.onTogglePreview(targetTrack)}
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-snug font-medium break-words">{group.target.title}</p>
          <p className="mt-0.5 text-xs leading-snug break-words text-muted-foreground">
            <ArtistLinks
              artists={group.target.artists}
              onOpenArtist={(id) => props.onNavigate({ kind: "artist", id })}
            />
            {group.target.album && (
              <>
                {" · "}
                {group.target.albumId ? (
                  <button
                    type="button"
                    className="underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => props.onNavigate({ kind: "album", id: group.target.albumId! })}
                  >
                    {group.target.album}
                  </button>
                ) : (
                  group.target.album
                )}
              </>
            )}
            {` · ${kindLabel(group.targetKind)} · ${shortId(group.target.id)}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div className="text-right text-xs text-muted-foreground tabular-nums">
            <div className="font-medium text-foreground">
              {formatListens(group.totalListens)} total
            </div>
            <div>
              {formatListens(group.targetListens)} direct · {groupBreakdown(group)}
            </div>
          </div>
          {targetWatchUrl && (
            <IconButton
              label="Open on YouTube Music"
              size="icon-xs"
              onClick={() => void openUrl(targetWatchUrl)}
            >
              <IconExternalLink size={14} />
            </IconButton>
          )}
        </div>
      </div>

      <ul className="flex flex-col gap-1.5 border-l border-border/70 pl-3">
        {group.versions.map((ver) => {
          const verTrack = heardTrack(ver.song);
          const verWatchUrl = youtubeWatchUrl(ver.song.id);
          const verPreviewing = props.previewPlayingId === verTrack.id;
          const verPreviewLoading = props.previewLoadingId === verTrack.id;
          const reason = linkReason(group, ver);
          const source = linkSourceInfo(ver.by);

          return (
            <li
              key={ver.song.id}
              className="group/row flex items-start justify-between gap-2 rounded-md bg-secondary/40 px-2.5 py-2"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <PreviewArt
                  thumbnails={songThumbnails(ver.song)}
                  size="sm"
                  isLocal={sourceOf(verTrack.id) === "local"}
                  playing={verPreviewing}
                  loading={verPreviewLoading}
                  onToggle={() => props.onTogglePreview(verTrack)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs leading-snug font-medium break-words">
                      {ver.song.title}
                    </span>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            tabIndex={0}
                            className="shrink-0 rounded bg-accent/80 px-1.5 py-0.5 text-[10px] text-foreground/90"
                          >
                            {reason.label}
                          </span>
                        }
                      />
                      <TooltipContent>{reason.detail}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            tabIndex={0}
                            className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >
                            {source.label}
                          </span>
                        }
                      />
                      <TooltipContent>{source.detail}</TooltipContent>
                    </Tooltip>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug break-words text-muted-foreground">
                    <ArtistLinks
                      artists={ver.song.artists}
                      onOpenArtist={(id) => props.onNavigate({ kind: "artist", id })}
                    />
                    {ver.song.album && (
                      <>
                        {" · "}
                        {ver.song.albumId ? (
                          <button
                            type="button"
                            className="underline-offset-2 hover:text-foreground hover:underline"
                            onClick={() =>
                              props.onNavigate({ kind: "album", id: ver.song.albumId! })
                            }
                          >
                            {ver.song.album}
                          </button>
                        ) : (
                          ver.song.album
                        )}
                      </>
                    )}
                    {` · ${kindLabel(ver.kind)} · ${shortId(ver.song.id)} · ${formatListens(ver.listens)}`}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {verWatchUrl && (
                  <IconButton
                    label="Open on YouTube Music"
                    size="icon-xs"
                    onClick={() => void openUrl(verWatchUrl)}
                  >
                    <IconExternalLink size={14} />
                  </IconButton>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={props.isBusy}
                  onClick={() => props.onUnlink(ver.song.id)}
                >
                  <IconLinkOff />
                  Unlink
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </li>
  );
});
