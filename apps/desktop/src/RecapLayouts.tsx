import type { ReactNode } from "react";
import { IconPlayerPauseFilled, IconPlayerPlayFilled } from "@tabler/icons-react";
import type { Recap } from "@ymusic/ipc";

import { Art } from "@/components/Art";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import {
  type Bar,
  bars,
  formatListens,
  formatMinutes,
  hourBars,
  peak,
  type Period,
  periodLabel,
} from "./recap.ts";
import { RecapChart } from "./RecapChart.tsx";
import {
  AlbumCards,
  ArtistArt,
  ArtistCards,
  openArtist,
  PlayableArt,
  Section,
  SongCards,
  SongRows,
  Totals,
  useTopTracks,
} from "./RecapParts.tsx";
import type { RecapLayout } from "./recapPreview.ts";

interface LayoutProps {
  recap: Recap;
  period: Period;
  now: Date;
  actions: BrowseActions;
  /** Changes with the period shown, to replay the chart's rise. */
  animationKey: string;
}

export function RecapLayoutView(props: LayoutProps & { layout: RecapLayout }) {
  switch (props.layout) {
    case "classic":
      return <Classic {...props} />;
    case "spotlight":
      return <Spotlight {...props} />;
    case "grid":
      return <Grid {...props} />;
    case "story":
      return <Story {...props} />;
  }
}

function seriesOf(props: LayoutProps): { overTime: Bar[]; hours: Bar[] } {
  return {
    overTime: bars(props.period, props.recap.days, props.now),
    hours: hourBars(props.recap.hours),
  };
}

/** Today's page: totals, the three top lists, then the chart. */
function Classic(props: LayoutProps) {
  const { recap, actions } = props;
  return (
    <>
      <Totals recap={recap} />
      {recap.topSongs.length > 0 && (
        <Section title="Top songs">
          <SongRows recap={recap} actions={actions} />
        </Section>
      )}
      {recap.topArtists.length > 0 && (
        <Section title="Top artists">
          <ArtistCards artists={recap.topArtists} onOpen={actions.onOpen} />
        </Section>
      )}
      {recap.topAlbums.length > 0 && (
        <Section title="Top albums">
          <AlbumCards albums={recap.topAlbums} onOpen={actions.onOpen} />
        </Section>
      )}
      <Section title="When you listened">
        <RecapChart {...seriesOf(props)} animationKey={props.animationKey} />
      </Section>
    </>
  );
}

/** The top song large, with a sentence for the totals, then the rest. */
function Spotlight(props: LayoutProps) {
  const { recap, actions } = props;
  const { tracks, play } = useTopTracks(recap, actions);
  const song = recap.topSongs[0];
  const track = tracks[0];
  const artist = recap.topArtists[0];

  return (
    <>
      {song && track && (
        <section className="relative overflow-hidden rounded-2xl bg-secondary">
          {track.thumbnails.length > 0 && (
            <Art
              thumbnails={track.thumbnails}
              width={96}
              className="absolute inset-0 size-full scale-125 object-cover opacity-40 blur-3xl"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-r from-background/90 via-background/50 to-transparent" />
          <div className="relative flex items-end gap-6 p-6">
            <PlayableArt
              track={track}
              actions={actions}
              width={208}
              iconSize={40}
              className="group size-52 rounded-lg shadow-2xl"
            />
            <div className="flex min-w-0 flex-col gap-2 pb-1">
              <span className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                Your top song, {periodLabel(props.period).toLowerCase()}
              </span>
              <h2 className="line-clamp-2 text-4xl font-bold">{track.title}</h2>
              <span className="truncate text-muted-foreground">
                {track.artists.map((a) => a.name).join(", ")}
              </span>
              <span className="text-sm text-muted-foreground tabular-nums">
                {formatListens(song.listens)} • {formatMinutes(song.listenedMs)}
              </span>
              <div>
                <PlayButton
                  playing={track.id === actions.currentId && actions.playing}
                  onClick={() => play(track)}
                />
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="flex flex-wrap items-center justify-between gap-6">
        <div className="flex flex-col gap-1">
          <p className="text-3xl font-bold">
            You listened for <span className="tabular-nums">{formatMinutes(recap.listenedMs)}</span>
          </p>
          <p className="text-muted-foreground">
            {formatListens(recap.listens)} of {count(recap.songs, "song")} by{" "}
            {count(recap.artists, "artist")}
          </p>
        </div>
        {artist && (
          <button
            type="button"
            disabled={openArtist(artist, actions.onOpen) === null}
            onClick={openArtist(artist, actions.onOpen) ?? undefined}
            className="flex items-center gap-3 rounded-full bg-secondary py-1.5 pr-5 pl-1.5 text-left outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArtistArt artist={artist} width={56} className="size-14" />
            <span className="flex flex-col">
              <span className="text-xs text-muted-foreground">Top artist</span>
              <span className="font-semibold">{artist.name}</span>
              <span className="text-xs text-muted-foreground">{formatListens(artist.listens)}</span>
            </span>
          </button>
        )}
      </section>

      <RecapChart {...seriesOf(props)} animationKey={props.animationKey} />

      {recap.topSongs.length > 1 && (
        <Section title="Top songs">
          <SongRows recap={recap} actions={actions} />
        </Section>
      )}
      {recap.topArtists.length > 0 && (
        <Section title="Top artists">
          <ArtistCards artists={recap.topArtists} onOpen={actions.onOpen} />
        </Section>
      )}
      {recap.topAlbums.length > 0 && (
        <Section title="Top albums">
          <AlbumCards albums={recap.topAlbums} onOpen={actions.onOpen} />
        </Section>
      )}
    </>
  );
}

/** A dashboard: tiles and cards on one grid. */
function Grid(props: LayoutProps) {
  const { recap, actions } = props;
  const artist = recap.topArtists[0];
  return (
    <div className="grid grid-cols-4 gap-3">
      <Totals recap={recap} className="col-span-4" tile="bg-card py-4" />

      <RecapChart
        {...seriesOf(props)}
        animationKey={props.animationKey}
        className="col-span-4 bg-card lg:col-span-3"
      />
      {artist && (
        <button
          type="button"
          disabled={openArtist(artist, actions.onOpen) === null}
          onClick={openArtist(artist, actions.onOpen) ?? undefined}
          className="col-span-4 flex items-center gap-4 rounded-xl bg-card p-4 text-left outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring lg:col-span-1 lg:flex-col lg:justify-center lg:text-center"
        >
          <ArtistArt artist={artist} width={128} className="size-20 lg:size-32" />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs text-muted-foreground">Top artist</span>
            <span className="truncate text-lg font-semibold">{artist.name}</span>
            <span className="text-xs text-muted-foreground">{formatListens(artist.listens)}</span>
          </span>
        </button>
      )}

      {recap.topSongs.length > 0 && (
        <Tile title="Top songs" className="col-span-4">
          <SongCards
            recap={recap}
            actions={actions}
            className="grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))]"
          />
        </Tile>
      )}
      {recap.topArtists.length > 0 && (
        <Tile title="Top artists" className="col-span-4 xl:col-span-2">
          <ArtistCards
            artists={recap.topArtists}
            onOpen={actions.onOpen}
            className="grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))]"
          />
        </Tile>
      )}
      {recap.topAlbums.length > 0 && (
        <Tile title="Top albums" className="col-span-4 xl:col-span-2">
          <AlbumCards
            albums={recap.topAlbums}
            onOpen={actions.onOpen}
            className="grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))]"
          />
        </Tile>
      )}
    </div>
  );
}

function Tile(props: { title: string; className?: string | undefined; children: ReactNode }) {
  return (
    <section className={cn("flex flex-col gap-3 rounded-xl bg-card p-4", props.className)}>
      <h2 className="font-semibold">{props.title}</h2>
      {props.children}
    </section>
  );
}

/** One figure or top item per screen, read top to bottom like a year-end recap. */
function Story(props: LayoutProps) {
  const { recap, actions } = props;
  const { tracks, play } = useTopTracks(recap, actions);
  const series = seriesOf(props);
  const busiest = peak(series.overTime);
  const hour = peak(series.hours);
  const song = recap.topSongs[0];
  const track = tracks[0];
  const artist = recap.topArtists[0];

  return (
    <div className="flex flex-col gap-4">
      <Slide eyebrow={periodLabel(props.period)}>
        <span className="text-8xl font-black tracking-tight tabular-nums">
          {Math.round(recap.listenedMs / 60_000).toLocaleString()}
        </span>
        <span className="text-2xl font-semibold">minutes of music</span>
        <span className="text-muted-foreground">
          {formatListens(recap.listens)}, {count(recap.songs, "song")},{" "}
          {count(recap.artists, "artist")}
        </span>
      </Slide>

      {song && track && (
        <Slide eyebrow="Your top song" backdrop={track.thumbnails}>
          <PlayableArt
            track={track}
            actions={actions}
            width={224}
            iconSize={48}
            className="group size-56 cursor-pointer rounded-lg shadow-2xl"
          />
          <span className="text-4xl font-bold">{track.title}</span>
          <span className="text-muted-foreground">
            {track.artists.map((a) => a.name).join(", ")} • {formatListens(song.listens)}
          </span>
          <PlayButton
            playing={track.id === actions.currentId && actions.playing}
            onClick={() => play(track)}
          />
        </Slide>
      )}

      {artist && (
        <Slide eyebrow="Your top artist">
          <ArtistArt artist={artist} width={192} className="size-48 shadow-2xl" />
          <span className="text-4xl font-bold">{artist.name}</span>
          <span className="text-muted-foreground">
            {formatListens(artist.listens)} • {formatMinutes(artist.listenedMs)}
          </span>
        </Slide>
      )}

      {recap.topSongs.length > 1 && (
        <Slide eyebrow="Your top five">
          <ol className="flex w-full max-w-lg flex-col gap-1 text-left">
            {recap.topSongs.slice(0, 5).map((top, index) => {
              const t = tracks[index]!;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => play(t)}
                    className="group flex w-full items-center gap-4 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="w-8 text-3xl font-black text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <PlayableArt
                      track={t}
                      actions={actions}
                      width={48}
                      className="size-12 rounded"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-lg font-semibold">{t.title}</span>
                      <span className="truncate text-sm text-muted-foreground">
                        {t.artists.map((a) => a.name).join(", ")}
                      </span>
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {formatListens(top.listens)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Slide>
      )}

      <Slide eyebrow="When you listened">
        {busiest && (
          <span className="text-3xl font-bold">
            Most of it {props.period.kind === "days" ? "on" : "in"} {busiest.title}
          </span>
        )}
        {hour && (
          <span className="text-muted-foreground">
            and most often between {hour.title.replace(" to ", " and ")}
          </span>
        )}
        <RecapChart
          {...series}
          animationKey={props.animationKey}
          className="mt-4 w-full bg-background/40 text-left"
        />
      </Slide>

      {recap.topAlbums.length > 0 && (
        <Slide eyebrow="Your top albums">
          <AlbumCards
            albums={recap.topAlbums.slice(0, 5)}
            onOpen={actions.onOpen}
            className="flex w-full flex-wrap justify-center text-left [&>li]:w-36"
          />
        </Slide>
      )}
    </div>
  );
}

function Slide(props: {
  eyebrow: string;
  backdrop?: Parameters<typeof Art>[0]["thumbnails"];
  children: ReactNode;
}) {
  return (
    <section className="relative flex min-h-[26rem] flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl bg-gradient-to-b from-secondary to-background px-8 py-12 text-center">
      {props.backdrop && props.backdrop.length > 0 && (
        <Art
          thumbnails={props.backdrop}
          width={96}
          className="absolute inset-0 size-full scale-125 object-cover opacity-30 blur-3xl"
        />
      )}
      <div className="relative flex w-full flex-col items-center gap-3">
        <span className="text-xs font-medium tracking-widest text-muted-foreground uppercase">
          {props.eyebrow}
        </span>
        {props.children}
      </div>
    </section>
  );
}

function PlayButton(props: { playing: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="mt-1 inline-flex h-9 items-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {props.playing ? <IconPlayerPauseFilled size={16} /> : <IconPlayerPlayFilled size={16} />}
      {props.playing ? "Pause" : "Play"}
    </button>
  );
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;
}

/** Blocks in the shape of `layout`, for while a period loads. */
export function RecapSkeleton(props: { layout: RecapLayout }) {
  switch (props.layout) {
    case "spotlight":
      return (
        <div className="flex flex-col gap-8">
          <Skeleton className="h-64 w-full rounded-2xl" />
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-56 w-full rounded-xl" />
          <Rows />
        </div>
      );
    case "grid":
      return (
        <div className="grid grid-cols-4 gap-3">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
          <Skeleton className="col-span-4 h-64 rounded-xl lg:col-span-3" />
          <Skeleton className="col-span-4 h-64 rounded-xl lg:col-span-1" />
          <Skeleton className="col-span-4 h-60 rounded-xl" />
        </div>
      );
    case "story":
      return (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-[26rem] w-full rounded-2xl" />
          <Skeleton className="h-[26rem] w-full rounded-2xl" />
        </div>
      );
    case "classic":
      return (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-16" />
            ))}
          </div>
          <Rows />
        </div>
      );
  }
}

function Rows() {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
