import { type ReactNode, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  IconChevronRight,
  IconLink,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
} from "@tabler/icons-react";
import type { AudioQuality } from "@ymusic/core";
import { historyRecap, historyUnmatchedCount, isTauri, type Recap } from "@ymusic/ipc";

import { Chip } from "@/components/Chip";
import { Empty } from "@/components/Empty";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import { useCoverColor } from "./coverColor.ts";
import { MatchReviewDialog } from "./MatchReview.tsx";
import {
  formatListens,
  formatMinutes,
  type Period,
  periodKey,
  periodLabel,
  periods,
  rangeOf,
  recapQueryDefaults,
  useHistorySaved,
} from "./recap.ts";
import { type ChartControls, DEFAULT_CHART, RecapChart } from "./RecapChart.tsx";
import {
  AlbumCards,
  ArtistArt,
  ArtistRows,
  openArtist,
  PlayableArt,
  SongRows,
  Totals,
  useDelayed,
  useTopTracks,
} from "./RecapParts.tsx";
import { Byline } from "./TrackList.tsx";

/** How many songs, artists and albums each top list holds. */
const TOP = 10;

/**
 * The listening history on this device, summed up for any stretch of time:
 * what you heard most, who, and when. YouTube Music only shows its Recap once
 * a year and never sees local files; this one counts both, all year round.
 */
export function RecapView(props: {
  actions: BrowseActions;
  account: string | null;
  audioQuality: AudioQuality;
  volume: number | null;
  matchWithAccount: boolean;
  onMatchWithAccount: (next: boolean) => void;
  keepingHistory: boolean;
}) {
  const [period, setPeriod] = useState<Period>({ kind: "days", days: 30 });
  const [reviewOpen, setReviewOpen] = useState(false);
  // Kept here, above anything that changes with the period, so picking
  // another period leaves the chart as it was.
  const [chart, setChart] = useState<ChartControls>(DEFAULT_CHART);
  // Fixed for the page's life, so the ranges and chart agree with each other.
  const [now] = useState(() => new Date());
  const recap = useQuery({
    ...recapQueryDefaults,
    queryKey: ["recap", periodKey(period)],
    queryFn: async () => ({ period, summary: await historyRecap(rangeOf(period, now, TOP)) }),
  });
  const saved = useHistorySaved();
  const unmatchedQuery = useQuery({
    queryKey: ["match-review-count"],
    queryFn: historyUnmatchedCount,
    enabled: isTauri,
    staleTime: 0,
  });
  const unmatchedCount = unmatchedQuery.data ?? 0;
  const data = recap.data?.summary;
  // The period `data` is for, which lags the chip picked while the next loads.
  const shown = recap.data?.period ?? period;
  const choices = periods(now, data?.firstListenAt ?? null);
  const loading = useDelayed(recap.isPlaceholderData);
  const pending = data === undefined || loading;
  const empty = data !== undefined && data.listens === 0 && data.listenedMs === 0;
  const chartCard = <RecapChart controls={chart} onControls={setChart} now={now} />;

  return (
    <div className="@container flex flex-col gap-6 px-3 pt-2 pb-6">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">Recap</h1>
          {isTauri && (
            <Button variant="secondary" size="sm" onClick={() => setReviewOpen(true)}>
              <IconLink />
              Match songs{unmatchedCount > 0 ? ` (${unmatchedCount})` : ""}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {choices.map((choice) => {
            const key = periodKey(choice);
            const active = key === periodKey(period);
            return (
              <Chip key={key} selected={active} onClick={() => setPeriod(choice)}>
                {active && loading && <Spinner size={14} label="Loading" />}
                {periodLabel(choice)}
              </Chip>
            );
          })}
        </div>
      </header>

      {!saved && (
        <p role="alert" className="text-sm text-destructive">
          Your saved listening history could not be opened, so this only has what you heard since
          yMusic started, and it is lost when you quit. The log has the details.
        </p>
      )}
      {!props.keepingHistory && (
        <p className="text-sm text-muted-foreground">
          The listening history is off in Settings, so new songs are not counted.
        </p>
      )}

      {data?.hasEstimates && !recap.isError && (
        <p className="text-xs text-muted-foreground">
          Imported YouTube Music history has each song at most once a day, so repeats are missing
          and listening time is estimated.
        </p>
      )}

      {recap.isError ? (
        <Empty text="Recap could not be read. The log has the details." />
      ) : empty && !loading ? (
        <>
          <Empty
            text={`Nothing heard ${shown.kind === "all" ? "yet" : "in this time"}. A song counts once you have heard half of it, or four minutes.`}
          />
          {/* The chart has its own timeframe, which may well have plays. */}
          {shown.kind !== "all" && chartCard}
        </>
      ) : (
        <div aria-busy={pending} className="grid grid-cols-12 gap-3">
          {pending ? <TopSkeleton /> : <Tops recap={data} period={shown} actions={props.actions} />}
          {chartCard}
          {pending ? <ListsSkeleton /> : <Lists recap={data} actions={props.actions} />}
        </div>
      )}
      <MatchReviewDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        account={props.account}
        audioQuality={props.audioQuality}
        volume={props.volume}
        matchWithAccount={props.matchWithAccount}
        onMatchWithAccount={props.onMatchWithAccount}
        actions={props.actions}
      />
    </div>
  );
}

/** The top song and artist side by side, then the totals. */
function Tops(props: { recap: Recap; period: Period; actions: BrowseActions }) {
  const { recap, actions } = props;
  const { tracks, play } = useTopTracks(recap, actions);
  const song = recap.topSongs[0];
  const track = tracks[0];
  const artist = recap.topArtists[0];
  const openTop = artist ? openArtist(artist, actions.onOpen) : null;
  const playing = track !== undefined && track.id === actions.currentId && actions.playing;
  const tint = useCoverColor(track?.thumbnails[0]?.url);

  return (
    <>
      {song && track && (
        <section
          aria-label="Top song"
          className={cn(
            "relative col-span-12 overflow-hidden rounded-xl bg-card",
            artist && "@3xl:col-span-8",
          )}
        >
          {/*
            A gradient from the cover's own colour rather than the cover
            blurred: a blur that large streaks in WebKit. Grain dithers the
            8-bit steps a gradient this dark and wide would show. Gradients
            don't animate, so the layer's opacity does, and each song gets a
            layer of its own to fade in. The grain is inside it: beside it, WebKit
            drops the grain's blend until the fade ends, then darkens the card.
          */}
          <div
            key={track.id}
            aria-hidden
            className={cn(
              "absolute inset-0 isolate transition-opacity duration-500",
              tint ? "opacity-100" : "opacity-0",
            )}
            style={
              tint
                ? {
                    background: `radial-gradient(120% 140% at 100% 0%, color-mix(in oklab, ${tint} 40%, var(--card)) 0%, color-mix(in oklab, ${tint} 14%, var(--card)) 45%, var(--card) 85%)`,
                  }
                : undefined
            }
          >
            <div className="grain absolute inset-0" />
          </div>
          <div className="relative flex items-center gap-4 p-4 @md:gap-5">
            <button
              type="button"
              aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
              onClick={() => play(track)}
              className="group shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PlayableArt
                track={track}
                actions={actions}
                width={144}
                iconSize={36}
                className="size-24 rounded-lg shadow-xl @md:size-28 @xl:size-36"
              />
            </button>
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Top song, {periodLabel(props.period).toLowerCase()}
              </span>
              <h2 className="line-clamp-2 text-xl font-bold @md:text-2xl @xl:text-3xl">
                {track.title}
              </h2>
              <Byline track={track} onOpen={undefined} hideAlbum className="text-sm" />
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatListens(song.listens)} • {formatMinutes(song.listenedMs)}
              </span>
              <div className="mt-2">
                <Button
                  size="lg"
                  className="rounded-full bg-foreground px-4 text-background hover:bg-foreground/90"
                  onClick={() => play(track)}
                >
                  {playing ? (
                    <IconPlayerPauseFilled size={16} />
                  ) : (
                    <IconPlayerPlayFilled size={16} />
                  )}
                  {playing ? "Pause" : "Play"}
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}
      {artist && (
        <button
          type="button"
          disabled={openTop === null}
          onClick={openTop ?? undefined}
          className={cn(
            "group col-span-12 flex items-center gap-4 rounded-xl bg-card p-4 text-left outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring @3xl:flex-col @3xl:justify-center @3xl:text-center",
            song ? "@3xl:col-span-4" : "",
          )}
        >
          <ArtistArt artist={artist} width={128} className="size-20 shrink-0 @3xl:size-28" />
          <span className="flex min-w-0 flex-1 flex-col @3xl:flex-none">
            <span className="text-xs font-medium text-muted-foreground">Top artist</span>
            <span className="truncate text-lg font-semibold">{artist.name}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatListens(artist.listens)} • {formatMinutes(artist.listenedMs)}
            </span>
          </span>
          {openTop && (
            <IconChevronRight
              size={18}
              className="shrink-0 text-muted-foreground @3xl:hidden"
              aria-hidden
            />
          )}
        </button>
      )}
      <Totals recap={recap} />
    </>
  );
}

function Lists(props: { recap: Recap; actions: BrowseActions }) {
  const { recap, actions } = props;
  return (
    <>
      {recap.topSongs.length > 0 && (
        <Tile title="Top songs" className={recap.topArtists.length > 0 ? "@4xl:col-span-7" : ""}>
          <SongRows recap={recap} actions={actions} />
        </Tile>
      )}
      {recap.topArtists.length > 0 && (
        <Tile title="Top artists" className={recap.topSongs.length > 0 ? "@4xl:col-span-5" : ""}>
          <ArtistRows artists={recap.topArtists} onOpen={actions.onOpen} />
        </Tile>
      )}
      {recap.topAlbums.length > 0 && (
        <Tile title="Top albums">
          <AlbumCards albums={recap.topAlbums} onOpen={actions.onOpen} />
        </Tile>
      )}
    </>
  );
}

function Tile(props: { title: string; className?: string; children: ReactNode }) {
  return (
    // A container of its own, so its lists lay out by the tile's width.
    <section
      className={cn(
        "@container col-span-12 flex flex-col gap-3 rounded-xl bg-card p-4",
        props.className,
      )}
    >
      <h2 className="font-semibold">{props.title}</h2>
      {props.children}
    </section>
  );
}

/** The top row and totals while a period loads, in their shape. */
function TopSkeleton() {
  return (
    <>
      <Skeleton className="col-span-12 h-44 rounded-xl bg-card @3xl:col-span-8" />
      <Skeleton className="col-span-12 h-28 rounded-xl bg-card @3xl:col-span-4 @3xl:h-44" />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="col-span-6 h-20 rounded-xl bg-card @xl:col-span-3" />
      ))}
    </>
  );
}

function ListsSkeleton() {
  return (
    <>
      <Skeleton className="col-span-12 h-80 rounded-xl bg-card @4xl:col-span-7 @4xl:h-[38rem]" />
      <Skeleton className="col-span-12 h-80 rounded-xl bg-card @4xl:col-span-5 @4xl:h-[38rem]" />
      <Skeleton className="col-span-12 h-96 rounded-xl bg-card" />
    </>
  );
}
