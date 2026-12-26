import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
  historySetArtistPicture,
  isTauri,
  type Recap,
  type RecapAlbum,
  type RecapArtist,
} from "@ymusic/ipc";
import type { Track } from "@ymusic/core";

import { Art } from "@/components/Art";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import { engine } from "./engine.ts";
import { formatListens, formatMinutes } from "./recap.ts";
import { Byline } from "./TrackList.tsx";

/** The top songs as tracks the queue can play, and playing from one of them. */
export function useTopTracks(recap: Recap, actions: BrowseActions) {
  const tracks = useMemo(() => recap.topSongs.map((s) => heardTrack(s.song)), [recap.topSongs]);
  const play = (track: Track) =>
    track.id === actions.currentId ? actions.onToggle() : actions.onPlay(tracks, track.id);
  return { tracks, play };
}

function Stat(props: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-card px-4 py-4">
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd className="text-xl font-semibold tabular-nums">{props.value}</dd>
    </div>
  );
}

/** Minutes, plays, songs and artists, as a list of tiles. */
export function Totals(props: { recap: Recap }) {
  const { recap } = props;
  return (
    <dl className="col-span-12 grid grid-cols-2 gap-3 @xl:grid-cols-4">
      <Stat label="Listened" value={formatMinutes(recap.listenedMs)} />
      <Stat label="Plays" value={recap.listens.toLocaleString()} />
      <Stat label="Songs" value={recap.songs.toLocaleString()} />
      <Stat label="Artists" value={recap.artists.toLocaleString()} />
    </dl>
  );
}

/** A cover with the play or pause glyph over it on hover, or while it plays. */
export function PlayableArt(props: {
  track: Track;
  actions: BrowseActions;
  width: number;
  className?: string | undefined;
  iconSize?: number;
}) {
  const current = props.track.id === props.actions.currentId;
  return (
    <span className={cn("relative block shrink-0 overflow-hidden", props.className)}>
      <Art
        thumbnails={props.track.thumbnails}
        width={props.width}
        className="size-full object-cover"
        fallback={<IconMusic size={Math.max(18, props.width / 4)} stroke={1.5} />}
      />
      <span
        className={cn(
          "absolute inset-0 items-center justify-center bg-black/50 text-white",
          current ? "flex" : "hidden group-hover:flex",
        )}
      >
        {current && props.actions.playing ? (
          <IconPlayerPauseFilled size={props.iconSize ?? 18} />
        ) : (
          <IconPlayerPlayFilled size={props.iconSize ?? 18} />
        )}
      </span>
    </span>
  );
}

/** The top songs as numbered rows, as on an album page. */
export function SongRows(props: { recap: Recap; actions: BrowseActions }) {
  const { tracks, play } = useTopTracks(props.recap, props.actions);
  const tops = props.recap.topSongs;
  const half = Math.ceil(tops.length / 2);
  return (
    // Two columns once there's room, read down the first and then the second.
    <ol
      className="grid grid-cols-1 gap-x-6 @2xl:grid-flow-col @2xl:grid-cols-2"
      style={{ gridTemplateRows: `repeat(${half}, auto)` }}
    >
      {tops.map((top, index) => {
        const track = tracks[index]!;
        const current = track.id === props.actions.currentId;
        return (
          <li key={track.id}>
            <button
              type="button"
              onClick={() => play(track)}
              className="group flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <PlayableArt
                track={track}
                actions={props.actions}
                width={40}
                className="size-10 rounded"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn("truncate text-sm", current && "text-primary")}>
                  {track.title}
                </span>
                <Byline track={track} onOpen={undefined} hideAlbum />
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

export function openArtist(artist: RecapArtist, onOpen: BrowseActions["onOpen"]) {
  const channelId = artist.channelId;
  return channelId === null ? null : () => onOpen({ kind: "artist", id: channelId });
}

/**
 * The artist's own picture. The first time, YouTube is asked for it, without
 * the account, and it is saved. Their most played song's cover stands in for an
 * artist only heard from local files, or when YouTube has no picture.
 */
function useArtistPicture(artist: RecapArtist): string | null {
  const { channelId } = artist;
  const missing = isTauri && artist.picture === null && channelId !== null;
  const fetched = useQuery({
    queryKey: ["artist-picture", channelId],
    queryFn: async () => {
      const page = await engine.artist(channelId!, { signedOut: true });
      const picture = page.avatar[0]?.url ?? null;
      if (picture !== null) {
        await historySetArtistPicture(channelId!, picture).catch((error: unknown) =>
          console.error("could not save an artist's picture", error),
        );
      }
      return picture;
    },
    enabled: missing,
  });
  // Nothing until YouTube answers, so a cover does not flash up first.
  if (missing && fetched.isPending) return null;
  return artist.picture ?? fetched.data ?? artist.cover;
}

export function ArtistArt(props: {
  artist: RecapArtist;
  width: number;
  className?: string | undefined;
}) {
  const picture = useArtistPicture(props.artist);
  return (
    <Art
      thumbnails={coverThumbnails(picture)}
      width={props.width}
      className={cn("aspect-square rounded-full object-cover", props.className)}
      fallback={<IconUser size={Math.max(24, props.width / 4)} stroke={1.5} />}
    />
  );
}

/** The top artists as numbered rows with round art, beside the top songs. */
export function ArtistRows(props: {
  artists: readonly RecapArtist[];
  onOpen: BrowseActions["onOpen"];
}) {
  return (
    <ol className="flex flex-col">
      {props.artists.map((artist, index) => {
        const open = openArtist(artist, props.onOpen);
        return (
          <li key={artist.channelId ?? artist.name}>
            <button
              type="button"
              disabled={open === null}
              onClick={open ?? undefined}
              className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="w-6 shrink-0 text-right text-sm text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              <ArtistArt artist={artist} width={40} className="size-10 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-sm">{artist.name}</span>
              <span className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {formatListens(artist.listens)}
                <br />
                {formatMinutes(artist.listenedMs)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export function AlbumCards(props: {
  albums: readonly RecapAlbum[];
  onOpen: BrowseActions["onOpen"];
}) {
  return (
    // Five across fits a top ten in two full rows; two across below that.
    <ul className="grid grid-cols-2 gap-4 @xl:grid-cols-5">
      {props.albums.map((album) => {
        const albumId = album.albumId;
        return (
          <Card
            key={album.albumId ?? `${album.title}\u001f${album.artist}`}
            title={album.title}
            subtitle={[album.artist, formatListens(album.listens)].filter(Boolean).join(" • ")}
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
      })}
    </ul>
  );
}

/** How long a read may take before Recap shows that it is loading. */
const LOADING_AFTER_MS = 150;

/** `value`, but true only once it has stayed true for `LOADING_AFTER_MS`. */
export function useDelayed(value: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setLate(true), LOADING_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [value]);
  return value && late;
}
