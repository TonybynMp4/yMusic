import { type ReactNode, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  IconDisc,
  IconMusic,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconUser,
} from "@tabler/icons-react";
import {
  coverThumbnails,
  heardTrack,
  historyRecap,
  isTauri,
  type Recap,
  type RecapAlbum,
  type RecapArtist,
} from "@ymusic/ipc";

import { Art } from "@/components/Art";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import {
  bars,
  type Bar,
  formatListens,
  formatMinutes,
  type Period,
  periodKey,
  periodLabel,
  periods,
  rangeOf,
} from "./recap.ts";

/** How many songs, artists and albums each top list shows. */
const TOP = 10;

/**
 * The listening history on this device, summed up for any stretch of time:
 * what you heard most, who, and when. YouTube Music only shows its Recap once
 * a year and never sees local files; this one counts both, all year round.
 */
export function RecapView(props: { actions: BrowseActions; keepingHistory: boolean }) {
  const [period, setPeriod] = useState<Period>({ kind: "days", days: 30 });
  // Fixed for the page's life, so the ranges and chart agree with each other.
  const [now] = useState(() => new Date());
  const recap = useQuery({
    queryKey: ["recap", periodKey(period)],
    queryFn: async () => ({ period, summary: await historyRecap(rangeOf(period, now, TOP)) }),
    // The last period stays up until the new one is read, so nothing jumps.
    placeholderData: keepPreviousData,
    enabled: isTauri,
    // A period read once stays good while the page is open: the end of a play
    // and clearing the history invalidate "recap". Opening the page again
    // reads afresh, since its `now` has moved on.
    staleTime: Infinity,
    refetchOnMount: "always",
  });
  const data = recap.data?.summary;
  // The period `data` is for, which lags the chip picked while the next loads.
  const shown = recap.data?.period ?? period;
  const choices = periods(now, data?.firstListenAt ?? null);

  return (
    <div className="flex flex-col gap-8 px-3 pt-2 pb-6">
      <header className="flex flex-col gap-3">
        <h1 className="text-2xl font-bold">Recap</h1>
        <div className="flex flex-wrap items-center gap-2">
          {choices.map((choice) => {
            const key = periodKey(choice);
            const active = key === periodKey(period);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setPeriod(choice)}
                className={cn(
                  "h-8 rounded-lg px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-foreground text-background"
                    : "bg-secondary text-foreground hover:bg-accent",
                )}
              >
                {periodLabel(choice)}
              </button>
            );
          })}
        </div>
      </header>

      {!props.keepingHistory && (
        <p className="text-sm text-muted-foreground">
          The listening history is off in Settings, so new songs are not counted.
        </p>
      )}

      {recap.isError ? (
        <Empty text="Recap could not be read. The log has the details." />
      ) : data === undefined ? (
        <Loading />
      ) : data.listens === 0 && data.listenedMs === 0 ? (
        <Empty
          text={`Nothing heard ${shown.kind === "all" ? "yet" : "in this time"}. A song counts once you have heard half of it, or four minutes.`}
        />
      ) : (
        <div
          aria-busy={recap.isPlaceholderData}
          className={cn(
            "flex flex-col gap-8 transition-opacity",
            recap.isPlaceholderData && "pointer-events-none opacity-50 delay-150",
          )}
        >
          <Summary recap={data} period={shown} now={now} actions={props.actions} />
        </div>
      )}
    </div>
  );
}

function Summary(props: { recap: Recap; period: Period; now: Date; actions: BrowseActions }) {
  const { recap, actions } = props;
  const tracks = useMemo(() => recap.topSongs.map((s) => heardTrack(s.song)), [recap.topSongs]);

  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Listened" value={formatMinutes(recap.listenedMs)} />
        <Stat label="Plays" value={recap.listens.toLocaleString()} />
        <Stat label="Songs" value={recap.songs.toLocaleString()} />
        <Stat label="Artists" value={recap.artists.toLocaleString()} />
      </dl>

      {recap.topSongs.length > 0 && (
        <Section title="Top songs">
          <ol className="flex flex-col">
            {recap.topSongs.map((top, index) => {
              const track = tracks[index]!;
              const current = track.id === actions.currentId;
              return (
                <li key={track.id}>
                  <button
                    type="button"
                    onClick={() =>
                      current ? actions.onToggle() : actions.onPlay(tracks, track.id)
                    }
                    className="group flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <span className="relative size-10 shrink-0 overflow-hidden rounded">
                      <Art
                        thumbnails={track.thumbnails}
                        width={40}
                        className="size-full object-cover"
                        fallback={<IconMusic size={18} stroke={1.5} />}
                      />
                      <span
                        className={cn(
                          "absolute inset-0 flex items-center justify-center bg-black/50 text-white",
                          current ? "flex" : "hidden group-hover:flex",
                        )}
                      >
                        {current && actions.playing ? (
                          <IconPlayerPauseFilled size={18} />
                        ) : (
                          <IconPlayerPlayFilled size={18} />
                        )}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={cn("truncate text-sm", current && "text-primary")}>
                        {track.title}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {track.artists.map((a) => a.name).join(", ")}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                      {formatListens(top.listens)}
                      <br />
                      {formatMinutes(top.listenedMs)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Section>
      )}

      {recap.topArtists.length > 0 && (
        <Section title="Top artists">
          <Cards>
            {recap.topArtists.map((artist) => (
              <ArtistCard
                key={artist.channelId ?? artist.name}
                artist={artist}
                onOpen={actions.onOpen}
              />
            ))}
          </Cards>
        </Section>
      )}

      {recap.topAlbums.length > 0 && (
        <Section title="Top albums">
          <Cards>
            {recap.topAlbums.map((album) => (
              <AlbumCard
                key={album.albumId ?? `${album.title}\u001f${album.artist}`}
                album={album}
                onOpen={actions.onOpen}
              />
            ))}
          </Cards>
        </Section>
      )}

      <Section title="Listening over time">
        <Chart bars={bars(props.period, recap.days, props.now)} />
      </Section>

      <Section title="Time of day">
        <Chart
          bars={recap.hours.map((listenedMs, hour) => ({
            label: hour % 6 === 0 ? `${hour}:00` : "",
            title: `${hour}:00 to ${hour + 1}:00`,
            listenedMs,
          }))}
        />
      </Section>
    </>
  );
}

function Stat(props: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-secondary px-4 py-3">
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{props.value}</dd>
    </div>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{props.title}</h2>
      {props.children}
    </section>
  );
}

function Cards(props: { children: ReactNode }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-4">{props.children}</ul>
  );
}

function Card(props: {
  title: string;
  subtitle: string;
  art: ReactNode;
  onClick: (() => void) | null;
}) {
  const body = (
    <>
      {props.art}
      <span className="mt-2 block truncate text-sm">{props.title}</span>
      <span className="block truncate text-xs text-muted-foreground">{props.subtitle}</span>
    </>
  );
  return (
    <li className="min-w-0">
      {props.onClick ? (
        <button
          type="button"
          onClick={props.onClick}
          className="w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </button>
      ) : (
        <div>{body}</div>
      )}
    </li>
  );
}

function ArtistCard(props: { artist: RecapArtist; onOpen: BrowseActions["onOpen"] }) {
  const { artist } = props;
  const channelId = artist.channelId;
  return (
    <Card
      title={artist.name}
      subtitle={formatListens(artist.listens)}
      art={
        <Art
          thumbnails={coverThumbnails(artist.cover)}
          width={144}
          className="aspect-square w-full rounded-full object-cover"
          fallback={<IconUser size={32} stroke={1.5} />}
        />
      }
      onClick={channelId === null ? null : () => props.onOpen({ kind: "artist", id: channelId })}
    />
  );
}

function AlbumCard(props: { album: RecapAlbum; onOpen: BrowseActions["onOpen"] }) {
  const { album } = props;
  const albumId = album.albumId;
  const subtitle = [album.artist, formatListens(album.listens)].filter(Boolean).join(" • ");
  return (
    <Card
      title={album.title}
      subtitle={subtitle}
      art={
        <Art
          thumbnails={coverThumbnails(album.cover)}
          width={144}
          className="aspect-square w-full rounded-md object-cover"
          fallback={<IconDisc size={32} stroke={1.5} />}
        />
      }
      onClick={albumId === null ? null : () => props.onOpen({ kind: "album", id: albumId })}
    />
  );
}

/** Bars scaled to the busiest one, each with its time on hover. */
function Chart(props: { bars: readonly Bar[] }) {
  const most = Math.max(1, ...props.bars.map((b) => b.listenedMs));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-32 items-end gap-1" role="list">
        {props.bars.map((bar, index) => (
          <div
            key={index}
            role="listitem"
            title={`${bar.title}: ${formatMinutes(bar.listenedMs)}`}
            aria-label={`${bar.title}: ${formatMinutes(bar.listenedMs)}`}
            className="flex h-full min-w-0 flex-1 items-end"
          >
            <div
              className={cn(
                "w-full rounded-t-sm",
                bar.listenedMs > 0 ? "bg-primary" : "bg-secondary",
              )}
              style={{ height: `${Math.max(2, (bar.listenedMs / most) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="flex gap-1">
        {props.bars.map((bar, index) => (
          <span
            key={index}
            className="min-w-0 flex-1 overflow-visible text-center text-[10px] whitespace-nowrap text-muted-foreground"
          >
            {bar.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-3 py-24 text-center text-sm text-muted-foreground">{text}</p>;
}

function Loading() {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-16" />
        ))}
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
