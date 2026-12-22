import { IconDots, IconPlayerPauseFilled, IconPlayerPlayFilled } from "@tabler/icons-react";
import { isPlayable, type Track, type TrackId } from "@ymusic/core";
import { Fragment, memo, type ReactNode, useMemo } from "react";

import { Art } from "@/components/Art";
import { VirtualList } from "@/components/VirtualList";
import { cn } from "@/lib/utils";
import { formatDuration } from "./format.ts";
import { InteractionArea, InteractionButton, useDisliked } from "./Interactions.tsx";
import { ReorderArea, ReorderHandle, rowKeys, sourceOf, useRowReorder } from "./rowReorder.tsx";
import { useScrollParent } from "./scroll.ts";
import type { Route } from "./useBrowse.ts";
import { UnavailableBadge } from "./UnavailableBadge.tsx";
import { useStableHandler } from "./useStableHandler.ts";

interface Props {
  /** Any source: a local file and a YouTube result render identically. */
  tracks: readonly Track[];
  currentId: TrackId | null;
  /** Whether the current track is playing rather than paused. */
  playing: boolean;
  onPlay: (id: TrackId) => void;
  /** Pauses or resumes the current track, from its row. */
  onToggle: () => void;
  /** Opens an artist or album page. Without it, bylines are plain text. */
  onOpen?: ((route: Route) => void) | undefined;
  /** Leave the album out of the byline, as on the album's own page. */
  hideAlbum?: boolean;
  /** Set on your own playlist: rows can be removed, and reordered. */
  editing?:
    | { onRemove: (index: number) => void; onMove: (from: number, to: number) => void }
    | undefined;
}

/** Every row is this tall, which is what lets long lists skip rendering most of them. */
const ROW_HEIGHT = 48;
/** Below this, rendering every row is cheaper than keeping track of which to render. */
const VIRTUAL_FROM = 60;
/**
 * Rows drawn past each edge of the viewport: about two screenfuls, so a
 * quick scroll lands on rows (and covers) already there.
 */
const OVERSCAN = 25;

export function TrackList(props: Props) {
  const scroller = useScrollParent();
  const { tracks, currentId, playing, hideAlbum } = props;
  // Rows get handlers that never change and call the latest props, so a
  // memoized row re-renders only when its own song or state does.
  const onPlay = useStableHandler(props.onPlay);
  const onToggle = useStableHandler(props.onToggle);
  const open = useStableHandler((route: Route) => props.onOpen?.(route));
  const onOpen = props.onOpen === undefined ? undefined : open;
  const move = useStableHandler((from: number, to: number) => props.editing?.onMove(from, to));
  const { drag, area } = useRowReorder(scroller, tracks.length, move);
  const remove = useStableHandler((index: number) => props.editing?.onRemove(index));
  const editable = props.editing !== undefined;
  const onRemove = editable ? remove : undefined;
  const keys = useMemo(() => rowKeys(tracks.map((track) => track.id)), [tracks]);
  if (tracks.length === 0) return null;

  // While a row is dragged, the rows draw in the order it would leave them.
  const row = (position: number, lifted = false) => {
    const index = sourceOf(position, drag);
    const track = tracks[index]!;
    const isCurrent = track.id === currentId;
    return (
      <Row
        track={track}
        index={index}
        isCurrent={isCurrent}
        playing={isCurrent && playing}
        onPlay={onPlay}
        onToggle={onToggle}
        onOpen={onOpen}
        hideAlbum={hideAlbum}
        onRemove={onRemove}
        moveId={editable ? keys[index] : undefined}
        position={position}
        lifted={lifted}
        placeholder={!lifted && drag?.from === index}
      />
    );
  };
  const key = (position: number) => keys[sourceOf(position, drag)]!;
  // Rows let the pointer through during a drag, so none lights up under it.
  const className = drag ? "pointer-events-none" : undefined;

  return (
    <ReorderArea area={area} lifted={drag && row(drag.to, true)}>
      {scroller && tracks.length >= VIRTUAL_FROM ? (
        <VirtualList
          count={tracks.length}
          scroller={scroller}
          rowHeight={ROW_HEIGHT}
          overscan={OVERSCAN}
          pinned={drag?.to}
          getKey={key}
          className={className}
          renderRow={row}
        />
      ) : (
        <ul className={className}>
          {tracks.map((_, position) => (
            <li key={key(position)}>{row(position)}</li>
          ))}
        </ul>
      )}
    </ReorderArea>
  );
}

interface RowProps {
  track: Track;
  isCurrent: boolean;
  /** Whether this row's song is playing: false on every row but the current one. */
  playing: boolean;
  onPlay: (id: TrackId) => void;
  onToggle: () => void;
  onOpen: ((route: Route) => void) | undefined;
  hideAlbum: boolean | undefined;
  /** Where the row is in the list, for removing it. */
  index: number;
  /** Set on your own playlist's rows, which can be removed and moved. */
  onRemove: ((index: number) => void) | undefined;
  moveId: string | undefined;
  /** Where the row is drawn, which a drag changes. */
  position: number;
  /** The copy that follows the pointer while the row is dragged. */
  lifted: boolean;
  /** The dragged row's place in the list, left empty for it to land in. */
  placeholder: boolean;
}

const Row = memo(function Row({
  track,
  index,
  isCurrent,
  playing,
  onPlay,
  onToggle,
  onOpen,
  hideAlbum,
  onRemove,
  moveId,
  position,
  lifted,
  placeholder,
}: RowProps) {
  // A song YouTube Music greys out shows as it does there: faded, and with
  // nothing to play. Its menu still works.
  const playable = isPlayable(track);
  const disliked = useDisliked(track);
  const dimmed = (disliked || !playable) && !isCurrent;
  const play = () => (isCurrent ? onToggle() : onPlay(track.id));
  const subject = {
    kind: "song" as const,
    track,
    ...(onRemove && { onRemoveFromPlaylist: () => onRemove(index) }),
  };
  return (
    // The whole row plays on click, for the mouse; the title is the real
    // button, for the keyboard. Byline links sit inside the row but not
    // inside that button, which cannot nest them. A right click opens the
    // same menu as the dots button.
    <InteractionArea
      subject={subject}
      onClick={() => playable && onPlay(track.id)}
      style={{ height: ROW_HEIGHT }}
      className={cn(
        "group flex cursor-default items-center gap-3 rounded-lg px-3 transition-colors",
        isCurrent ? "bg-accent" : "hover:bg-accent/60",
        moveId && "pl-1",
        lifted && "bg-accent",
        placeholder && "opacity-0",
      )}
    >
      {moveId && (
        <ReorderHandle
          id={moveId}
          position={position}
          label={track.title}
          className={cn("-mr-2", lifted && "opacity-100")}
        />
      )}
      <RowArt
        track={track}
        isCurrent={isCurrent}
        playing={playing}
        onClick={playable ? play : null}
        dimmed={dimmed}
      />
      <span className={cn("min-w-0 flex-1", dimmed && "opacity-40")}>
        {playable ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onPlay(track.id);
            }}
            className="block max-w-full truncate text-left text-sm outline-none focus-visible:underline"
          >
            {track.title}
          </button>
        ) : (
          <span className="block truncate text-sm">{track.title}</span>
        )}
        <Byline track={track} onOpen={onOpen} hideAlbum={hideAlbum} />
      </span>
      <UnavailableBadge availability={track.availability} />
      <InteractionButton
        subject={subject}
        className="text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100"
      />
      <span className="w-12 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        {formatDuration(track.durationMs)}
      </span>
    </InteractionArea>
  );
});

/**
 * The cover, and over it what YouTube Music shows there: bars moving while
 * the row plays, dots while it is paused, and a play (or pause) button on hover.
 */
function RowArt(props: {
  track: Track;
  isCurrent: boolean;
  playing: boolean;
  /** Null for a song that cannot be played, which gets no play button. */
  onClick: (() => void) | null;
  /** Fades the cover only, so the play button over it stays clear. */
  dimmed: boolean;
}) {
  const { isCurrent, playing } = props;
  const pauses = isCurrent && playing;
  return (
    <span className="relative shrink-0">
      <span className={cn("block", props.dimmed && "opacity-40")}>
        <Artwork track={props.track} size={36} />
      </span>
      {isCurrent && (
        <span className="absolute inset-0 flex items-center justify-center rounded bg-black/50 text-white group-hover:opacity-0">
          {playing ? <Equalizer /> : <IconDots size={18} stroke={2} />}
        </span>
      )}
      {props.onClick !== null && (
        <button
          type="button"
          aria-label={pauses ? "Pause" : "Play"}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            props.onClick?.();
          }}
          className="absolute inset-0 flex items-center justify-center rounded bg-black/50 text-white opacity-0 outline-none group-hover:opacity-100"
        >
          {pauses ? <IconPlayerPauseFilled size={16} /> : <IconPlayerPlayFilled size={16} />}
        </button>
      )}
    </span>
  );
}

/** Three bars rising and falling out of step. The animation lives in `styles.css`. */
function Equalizer() {
  return (
    <span className="flex h-3.5 items-end gap-0.5" aria-hidden>
      {[0, 1, 2].map((bar) => (
        <span key={bar} className="equalizer-bar h-full w-[3px] rounded-[1px] bg-current" />
      ))}
    </span>
  );
}

/**
 * "Artist, Artist • Album", each part a link when it has a page to open. With
 * `year`, the release year follows, as in the player bar.
 */
export function Byline({
  track,
  onOpen,
  hideAlbum,
  year,
  className,
}: {
  track: Track;
  onOpen: ((route: Route) => void) | undefined;
  hideAlbum?: boolean | undefined;
  year?: number | null;
  className?: string;
}) {
  const albumId = track.albumId;
  return (
    <span className={cn("block truncate text-xs text-muted-foreground", className)}>
      {track.artists.map((artist, i) => (
        <Fragment key={`${artist.name}:${i}`}>
          {i > 0 && ", "}
          {onOpen && artist.channelId ? (
            <BylineLink onClick={() => onOpen({ kind: "artist", id: artist.channelId! })}>
              {artist.name}
            </BylineLink>
          ) : (
            artist.name
          )}
        </Fragment>
      ))}
      {!hideAlbum && track.album && (
        <>
          {track.artists.length > 0 && " • "}
          {onOpen && albumId ? (
            <BylineLink onClick={() => onOpen({ kind: "album", id: albumId })}>
              {track.album}
            </BylineLink>
          ) : (
            track.album
          )}
        </>
      )}
      {year != null && ` • ${year}`}
    </span>
  );
}

/**
 * The song's title, opening its album when it has one: the nearest thing the
 * app has to a page for the song.
 */
export function TitleLink({
  track,
  onOpen,
  className,
}: {
  track: Track;
  onOpen: (route: Route) => void;
  className?: string;
}) {
  const albumId = track.albumId;
  if (!albumId) return <span className={cn("block truncate", className)}>{track.title}</span>;
  // The button itself truncates: inside a truncating span, an inline-block
  // button that overflows is dropped whole and leaves a bare ellipsis.
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onOpen({ kind: "album", id: albumId });
      }}
      className={cn(
        "block max-w-full truncate outline-none hover:underline focus-visible:underline",
        className,
      )}
    >
      {track.title}
    </button>
  );
}

function BylineLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  // A span, not a button: a button lays out as one block, which a truncated
  // byline cuts whole, leaving a gap where the name was.
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        onClick();
      }}
      className="cursor-pointer outline-none hover:text-foreground hover:underline focus-visible:underline"
    >
      {children}
    </span>
  );
}

/** Falls back to the first letter, so a missing cover still reads as a row. */
export function Artwork({ track, size = 36 }: { track: Track; size?: number }) {
  return (
    <Art
      thumbnails={track.thumbnails}
      width={size}
      // Preflight's `max-width: 100%` lets a squeezed parent shrink the cover,
      // and makes it count as nothing towards the parent's minimum width.
      className="max-w-none shrink-0 rounded text-xs"
      style={{ width: size, height: size }}
      fallback={track.title.slice(0, 1).toUpperCase()}
      // Song rows are virtualized, so one that exists is near the viewport
      // already; the browser's own lazy loading would only hold its cover back.
      lazy={false}
    />
  );
}
