import { IconArrowDown, IconArrowUp, IconX } from "@tabler/icons-react";
import { currentItemIndex, type QueueState, type Track, type TrackId } from "@ymusic/core";
import type { QueueFrom } from "@ymusic/ipc";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Art } from "@/components/Art";
import { FromDevice } from "@/components/FromDevice";
import { IconButton } from "@/components/IconButton";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { VirtualList } from "@/components/VirtualList";
import { cn } from "@/lib/utils";
import { InteractionArea, InteractionButton, useDisliked } from "./Interactions.tsx";
import { EditRadio, RadioChips } from "./RadioChips.tsx";
import {
  positionOf,
  ReorderArea,
  ReorderHandle,
  rowKeys,
  sourceOf,
  useRowReorder,
} from "./rowReorder.tsx";
import { Artwork } from "./TrackList.tsx";
import type { RadioEdit } from "./usePlayer.ts";
import { useStableHandler } from "./useStableHandler.ts";

const ROW_HEIGHT = 48;
/** Rows drawn past each edge of the viewport, as in `TrackList`. */
const OVERSCAN = 25;

interface Props {
  queue: QueueState;
  /** What the queue plays from, named above it as YouTube Music does. */
  playingFrom: QueueFrom | null;
  /** The queue's source is still loading, so more tracks are on the way. */
  filling: boolean;
  autoplay: boolean;
  onAutoplay: (on: boolean) => void;
  onJump: (id: TrackId) => void;
  onRemove: (id: TrackId) => void;
  /** Moves the track at playing position `from` to position `to`. */
  onMove: (from: number, to: number) => void;
  onClear: () => void;
  /** Plays a tuning chip's radio after the playing song, in place of what was to come. */
  onTune: (radio: string, playlistId: string, tracks: Track[], edited?: RadioEdit) => void;
}

/** Where the playing row is, relative to what the list shows. */
type Away = "above" | "below" | null;

/**
 * Where the row at `position` sits in the viewport. A row cut off by an edge
 * is `clipped`: still in view, so the list counts as following it, but worth
 * scrolling to when a new song lands there.
 */
function placement(viewport: HTMLDivElement, position: number): Away | "clipped" | "visible" {
  const top = position * ROW_HEIGHT;
  const { scrollTop, clientHeight } = viewport;
  if (top + ROW_HEIGHT <= scrollTop) return "above";
  if (top >= scrollTop + clientHeight) return "below";
  if (top < scrollTop || top + ROW_HEIGHT > scrollTop + clientHeight) return "clipped";
  return "visible";
}

/**
 * Keeps the playing row in view, as YouTube Music's queue does. Opening the
 * queue centres it, and when the song changes the list follows, unless you
 * have scrolled away from the old one to look at something else. While it is
 * out of view, `away` says which way it lies, for the button that goes back.
 *
 * `position` is where the playing row is drawn, which a drag can move.
 */
function useFollowPlaying(
  viewport: HTMLDivElement | null,
  position: number | null,
  dragging: boolean,
): { away: Away; reveal: () => void } {
  const [away, setAway] = useState<Away>(null);
  const following = useRef(true);
  /** The list last centred on opening; a new viewport is a queue just opened. */
  const opened = useRef<HTMLDivElement | null>(null);
  /** The position last seen, so only a new one is followed. */
  const previous = useRef<number | null>(null);
  /**
   * A smooth scroll to the playing row is under way. Until it arrives the row
   * reads as out of view, which is not you scrolling away from it.
   */
  const revealing = useRef(false);

  const scrollToPlaying = useCallback(
    (behavior: ScrollBehavior) => {
      if (!viewport || position === null) return;
      revealing.current = behavior === "smooth";
      const top = position * ROW_HEIGHT - (viewport.clientHeight - ROW_HEIGHT) / 2;
      viewport.scrollTo({ top: Math.max(0, top), behavior });
    },
    [viewport, position],
  );

  // A layout effect, so an opening queue is centred before it is painted
  // rather than scrolling in from the top.
  useLayoutEffect(() => {
    if (!viewport || position === null) return;
    const measure = () => {
      const where = placement(viewport, position);
      const next = where === "above" || where === "below" ? where : null;
      if (revealing.current) {
        if (next !== null) return;
        revealing.current = false;
      }
      setAway(next);
      following.current = next === null;
    };
    const moved = previous.current !== position;
    previous.current = position;
    if (opened.current !== viewport) {
      opened.current = viewport;
      scrollToPlaying("instant");
    }
    // A new song that has slipped out of view is brought back, unless the
    // old one was out of view too: then you were reading the list.
    else if (moved && following.current && !dragging) {
      if (placement(viewport, position) !== "visible") scrollToPlaying("smooth");
    }
    measure();
    // Scrolling by hand cuts a smooth scroll short, so stop waiting for it.
    // Listened for on the scroll area's root, which holds the scrollbar as
    // well as the viewport.
    const root = viewport.parentElement ?? viewport;
    const interrupt = () => {
      if (!revealing.current) return;
      revealing.current = false;
      measure();
    };
    viewport.addEventListener("scroll", measure, { passive: true });
    root.addEventListener("wheel", interrupt, { passive: true });
    root.addEventListener("pointerdown", interrupt);
    root.addEventListener("keydown", interrupt);
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", measure);
      root.removeEventListener("wheel", interrupt);
      root.removeEventListener("pointerdown", interrupt);
      root.removeEventListener("keydown", interrupt);
      observer.disconnect();
    };
  }, [viewport, position, dragging, scrollToPlaying]);

  return {
    away: position === null ? null : away,
    reveal: () => scrollToPlaying("smooth"),
  };
}

/**
 * The "Up next" tab of the expanded player.
 *
 * Fills whatever it is given rather than owning a width: on YouTube Music the
 * queue is one tab of the full-page player, not a permanent sidebar, so its
 * container decides the size.
 *
 * Autoplay suggestions follow the queue under their own heading, as in
 * YouTube Music. They are not part of the queue until one starts playing.
 */
export function Queue({
  queue,
  playingFrom,
  filling,
  autoplay,
  onAutoplay,
  onJump,
  onRemove,
  onMove,
  onClear,
  onTune,
}: Props) {
  const current = currentItemIndex(queue);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const queued = queue.order.length;
  const { drag, area } = useRowReorder(viewport, queued, onMove);
  const playing = useFollowPlaying(
    viewport,
    queue.cursor === null ? null : positionOf(queue.cursor, drag),
    drag !== null,
  );
  // Rows get handlers that never change and call the latest ones, so a
  // memoized row re-renders only when its own song or state does.
  const jump = useStableHandler(onJump);
  const remove = useStableHandler(onRemove);
  const { items, order } = queue;
  const keys = useMemo(
    () => rowKeys(order.map((item) => items[item]?.id ?? `${item}`)),
    [items, order],
  );

  if (queue.items.length === 0) {
    return (
      <p className="px-4 py-3 text-xs text-muted-foreground">
        Play a track, or add one from the library to line it up.
      </p>
    );
  }

  const suggested = queue.suggestions.length;
  // One list for both, so they scroll together; the heading takes a row.
  const count = queued + (suggested > 0 ? 1 + suggested : 0);
  const radio = playingFrom?.radio;

  const queuedRow = (position: number, lifted = false) => {
    const source = sourceOf(position, drag);
    const itemIndex = queue.order[source]!;
    const track = queue.items[itemIndex];
    if (!track) return null;
    return (
      <Row
        track={track}
        current={itemIndex === current}
        onJump={jump}
        onRemove={remove}
        moveId={keys[source]}
        position={position}
        lifted={lifted}
        placeholder={!lifted && drag?.from === source}
      />
    );
  };

  return (
    <div className="flex h-full flex-col">
      {playingFrom && (
        <div className="flex items-center gap-3 px-4 pt-3">
          {playingFrom.thumbnails && playingFrom.thumbnails.length > 0 && (
            <Art
              thumbnails={playingFrom.thumbnails}
              width={40}
              lazy={false}
              className="size-10 shrink-0 rounded"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">Playing from</p>
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <span className="truncate">{playingFrom.title}</span>
              {playingFrom.device && <FromDevice device={playingFrom.device} />}
            </p>
          </div>
          {radio && (
            <EditRadio
              radio={playingFrom.tuned ?? radio}
              variant="icon"
              onPlay={(tracks, cover, id) => {
                onTune(radio, id, tracks, {
                  title: cover?.title ?? "Radio",
                  thumbnails: cover?.thumbnails ?? [],
                });
              }}
            />
          )}
        </div>
      )}
      {radio && <RadioChips radio={radio} tuned={playingFrom.tuned ?? null} onTune={onTune} />}
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {queue.items.length} tracks
          {filling && <Spinner size={12} label="Loading more" />}
        </span>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Autoplay
            <Switch checked={autoplay} onCheckedChange={onAutoplay} />
          </label>
          <Button variant="ghost" size="xs" onClick={onClear} className="text-muted-foreground">
            Clear
          </Button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        <ScrollArea viewportRef={setViewport} className="h-full">
          {/* Queue order, not library order: `order` is the permutation that
              shuffle rewrites, so rendering it directly keeps the list honest. */}
          {viewport && (
            <ReorderArea area={area} lifted={drag && queuedRow(drag.to, true)}>
              <VirtualList
                count={count}
                scroller={viewport}
                rowHeight={ROW_HEIGHT}
                overscan={OVERSCAN}
                pinned={drag?.to}
                getKey={(position) =>
                  position < queued
                    ? keys[sourceOf(position, drag)]!
                    : position === queued
                      ? "autoplay"
                      : `suggestion:${queue.suggestions[position - queued - 1]?.id}`
                }
                // Rows let the pointer through during a drag, so none lights up under it.
                className={cn("px-2 pb-2", drag && "pointer-events-none")}
                renderRow={(position) => {
                  if (position < queued) return queuedRow(position);
                  if (position === queued) {
                    return (
                      <div
                        style={{ height: ROW_HEIGHT }}
                        className="flex items-end px-2 pb-2 text-xs font-medium text-muted-foreground"
                      >
                        Autoplay
                      </div>
                    );
                  }
                  const track = queue.suggestions[position - queued - 1];
                  if (!track) return null;
                  return <Row track={track} onJump={jump} suggestion />;
                }}
              />
            </ReorderArea>
          )}
        </ScrollArea>
        {/* Hidden during a drag, which uses the list's edges to scroll. */}
        {playing.away && !drag && (
          <Button
            variant="secondary"
            size="sm"
            onClick={playing.reveal}
            className={cn(
              "absolute left-1/2 -translate-x-1/2 rounded-full shadow-lg",
              playing.away === "above" ? "top-2" : "bottom-2",
            )}
          >
            {playing.away === "above" ? <IconArrowUp /> : <IconArrowDown />}
            Now playing
          </Button>
        )}
      </div>
    </div>
  );
}

const Row = memo(function Row({
  track,
  current = false,
  onJump,
  onRemove,
  moveId,
  position = 0,
  lifted = false,
  placeholder = false,
  suggestion = false,
}: {
  track: Track;
  current?: boolean;
  onJump: (id: TrackId) => void;
  onRemove?: (id: TrackId) => void;
  /** The row's key, on a row that can be moved. */
  moveId?: string | undefined;
  /** Where the row is drawn, which a drag changes. */
  position?: number;
  /** The copy that follows the pointer while the row is dragged. */
  lifted?: boolean;
  /** The dragged row's place in the list, left empty for it to land in. */
  placeholder?: boolean;
  /** An autoplay suggestion, faded unless hovered. A disliked one fades as far as a queued one does. */
  suggestion?: boolean;
}) {
  const remove = onRemove && (() => onRemove(track.id));
  const dimmed = useDisliked(track) && !current;
  return (
    <InteractionArea
      subject={{ kind: "song", track, ...(remove && { onRemove: remove }) }}
      style={{ height: ROW_HEIGHT }}
      className={cn(
        "group flex items-center gap-2 rounded-lg px-2 transition-colors",
        current ? "bg-accent" : "hover:bg-accent/60",
        lifted && "bg-accent",
        placeholder && "opacity-0",
        suggestion && !dimmed && "opacity-70 hover:opacity-100",
      )}
    >
      {moveId && (
        <ReorderHandle
          id={moveId}
          position={position}
          label={track.title}
          className={cn("-mx-1", lifted && "opacity-100")}
        />
      )}
      <button
        type="button"
        onClick={() => onJump(track.id)}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 text-left outline-none",
          dimmed && "opacity-40",
        )}
      >
        <Artwork track={track} size={36} />
        <span className="min-w-0">
          <span className={cn("block truncate text-sm", current && "text-brand")}>
            {track.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {track.artists[0]?.name}
          </span>
        </span>
      </button>
      <InteractionButton
        subject={{ kind: "song", track, ...(remove && { onRemove: remove }) }}
        size="icon-xs"
        className="text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100"
      />
      {remove && (
        <IconButton
          label="Remove from queue"
          onClick={remove}
          size="icon-xs"
          className="opacity-0 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
        >
          <IconX size={14} stroke={2} />
        </IconButton>
      )}
    </InteractionArea>
  );
});
