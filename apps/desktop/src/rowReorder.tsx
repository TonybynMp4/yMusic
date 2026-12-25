import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers";
import {
  Accessibility,
  Cursor,
  type DragDropManager,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  Feedback,
  KeyboardSensor,
  PointerSensor,
  PreventSelection,
} from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay, useDraggable } from "@dnd-kit/react";
import { IconGripVertical } from "@tabler/icons-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { cn } from "@/lib/utils";
import { useStableHandler } from "./useStableHandler.ts";

/** A drag in progress: the row picked up, and where it would land now. */
export interface Drag {
  from: number;
  to: number;
}

/** The row shown at `position` while a drag holds `from` over `to`. */
export function sourceOf(position: number, drag: Drag | null): number {
  if (!drag) return position;
  const { from, to } = drag;
  if (position === to) return from;
  if (from < to && position >= from && position < to) return position + 1;
  if (to < from && position > to && position <= from) return position - 1;
  return position;
}

/** Where the row at `source` is drawn while a drag holds `from` over `to`. */
export function positionOf(source: number, drag: Drag | null): number {
  if (!drag) return source;
  const { from, to } = drag;
  if (source === from) return to;
  if (from < to && source > from && source <= to) return source - 1;
  if (to < from && source >= to && source < from) return source + 1;
  return source;
}

/**
 * A key per row that follows its song when rows move, so a moved row keeps its
 * element, and the keyboard its focus. A list can hold the same song twice, so
 * its later copies are numbered.
 */
export function rowKeys(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const copy = seen.get(id) ?? 0;
    seen.set(id, copy + 1);
    return copy === 0 ? id : `${id}#${copy}`;
  });
}

/** How close to the list's top or bottom edge a drag starts scrolling it. */
const SCROLL_EDGE = 40;
const MODIFIERS = [RestrictToVerticalAxis];

const move = <T,>(list: readonly T[], { from, to }: Drag): T[] =>
  list.toSpliced(from, 1).toSpliced(to, 0, list[from]!);
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** `landed` says where the row held would go, given the event that let it go, if one did. */
function createPlugins(keys: () => readonly string[], landed: (release?: Event) => Drag | null) {
  const place = (position: number) => `position ${position + 1} of ${keys().length}`;
  const label = ({ source }: { source: { data: { label?: string } } | null }) =>
    source?.data.label ?? "Song";
  return [
    Accessibility.configure({
      announcements: {
        dragstart({ operation }: DragStartEvent) {
          const at = keys().indexOf(String(operation.source?.id));
          return at < 0 ? undefined : `Picked up ${label(operation)}, ${place(at)}.`;
        },
        dragmove({ operation, nativeEvent }: DragMoveEvent) {
          const drag = landed();
          // The pointer's own moves come with an event. The rest are from `show`.
          return drag && !nativeEvent
            ? `${label(operation)} moved to ${place(drag.to)}.`
            : undefined;
        },
        dragend({ operation, nativeEvent, canceled }: DragEndEvent) {
          const drag = landed(nativeEvent);
          if (!drag) return "Move cancelled.";
          return canceled
            ? `Move cancelled. ${label(operation)} is back at ${place(drag.from)}.`
            : `Dropped ${label(operation)} at ${place(drag.to)}.`;
        },
      },
    }),
    Cursor,
    // Rows change places at once, so the one held by the keyboard does too.
    Feedback.configure({ keyboardTransition: null }),
    PreventSelection,
  ];
}

/** The pointer sensor, and a keyboard one that moves the row held by whole rows. */
function createSensors(scroller: () => HTMLElement | null, step: (by: 1 | -1) => void) {
  class RowKeyboardSensor extends KeyboardSensor {
    protected override handleStart(...start: Parameters<KeyboardSensor["handleStart"]>) {
      const [event] = start;
      // Still down from the press that dropped the row.
      if (event.repeat) return event.preventDefault();
      // dnd-kit scrolls the row into view, going by its `offsetTop`. A
      // virtualized row is placed with a transform, so that is always zero, and
      // the list jumped to its top. The row has focus, so it is in view.
      const list = scroller();
      const top = list?.scrollTop ?? 0;
      super.handleStart(...start);
      if (list) list.scrollTop = top;
    }

    protected override handleKeyDown(...press: Parameters<KeyboardSensor["handleKeyDown"]>) {
      const [event] = press;
      // Still down from the press that picked the row up.
      if (event.repeat && (event.key === " " || event.key === "Enter")) {
        return event.preventDefault();
      }
      super.handleKeyDown(...press);
    }

    protected override handleMove(...[direction, event]: Parameters<KeyboardSensor["handleMove"]>) {
      event.preventDefault();
      if (direction === "up") step(-1);
      if (direction === "down") step(1);
    }
  }
  return [PointerSensor, RowKeyboardSensor];
}

/** What a drag needs until it ends, besides the row it holds. */
interface Grab {
  manager: DragDropManager;
  row: Element;
  /** Where the row was in the window. */
  top: number;
  /** Where the row lands with the pointer at `y`. Not there for the keyboard. */
  landing?: (y: number) => number;
  /** The frame that next follows the pointer. */
  frame?: number;
}

/**
 * Reordering rows by dragging their handle or from the keyboard, for the queue
 * and for your own playlists. The rows reorder as the drag goes, and the move
 * happens once, on release. Escape puts the row back.
 *
 * The list draws its rows in the order `drag` asks for (`sourceOf`), keyed by
 * `keys`, inside a `ReorderArea`, with a `ReorderHandle` in each row that can
 * move. `ids` are the songs that can, from the top.
 */
export function useRowReorder(
  scroller: HTMLElement | null,
  ids: readonly string[],
  onMove: (from: number, to: number) => void,
) {
  // Held by its key, so it is the same song that moves if the list changes.
  const [held, setHeld] = useState<{ key: string; to: number } | null>(null);
  // The keys as the last move left them. Numbered afresh, two copies of a song
  // would swap keys on passing each other, and the focus would change rows.
  const [arranged, setArranged] = useState<{ ids: string[]; keys: string[] } | null>(null);
  const keys = useMemo(
    () => (arranged && same(arranged.ids, ids) ? arranged.keys : rowKeys(ids)),
    [arranged, ids],
  );
  const from = held ? keys.indexOf(held.key) : -1;
  const drag = held && from >= 0 ? { from, to: Math.min(held.to, keys.length - 1) } : null;
  const grab = useRef<Grab | null>(null);
  const within = (to: number) => Math.min(keys.length - 1, Math.max(0, to));

  /** Draws the row held at `to`, or as near as the list goes. */
  const show = useStableHandler((to: number) => {
    const next = within(to);
    if (!held || !drag || !grab.current || next === drag.to) return;
    // At once, so the next key press or a release counts from here.
    flushSync(() => setHeld({ ...held, to: next }));
    const { manager, row, top, landing } = grab.current;
    const { initial, current } = manager.dragOperation.position;
    if (landing) return manager.actions.move({ to: current });
    row.scrollIntoView({ block: "nearest" });
    const y = initial.y + row.getBoundingClientRect().top - top;
    manager.actions.move({ to: { x: initial.x, y } });
  });
  /** Where a release would drop the row. The list may not have caught up with the pointer yet. */
  const landed = useStableHandler((release?: Event): Drag | null => {
    const landing = grab.current?.landing;
    if (!drag || !landing || !(release instanceof MouseEvent)) return drag;
    return {
      from: drag.from,
      to: within(landing(release.clientY)),
    };
  });
  const step = useStableHandler((by: 1 | -1) => {
    if (drag) show(drag.to + by);
  });
  const latestKeys = useStableHandler(() => keys);
  const list = useStableHandler(() => scroller);
  const [plugins] = useState(() => createPlugins(latestKeys, landed));
  const [sensors] = useState(() => createSensors(list, step));

  // The list can go away mid-drag, while what it scrolls stays.
  useEffect(() => () => cancelAnimationFrame(grab.current?.frame ?? 0), []);
  const lost = held !== null && drag === null;
  useEffect(() => {
    if (lost) grab.current?.manager.actions.stop({ canceled: true });
  }, [lost]);

  /**
   * Keeps the row held under the pointer, and scrolls the list while the
   * pointer is near its top or bottom edge or past it, faster the further it
   * goes.
   */
  const follow = (current: Grab, view: HTMLElement, start: number, rowHeight: number) => {
    const { position } = current.manager.dragOperation;
    const origin = position.initial.y + view.scrollTop;
    const landing = (y: number) => start + Math.round((y + view.scrollTop - origin) / rowHeight);
    const next = () => {
      const { top, bottom } = view.getBoundingClientRect();
      const { y } = position.current;
      const past = Math.min(0, y - (top + SCROLL_EDGE)) + Math.max(0, y - (bottom - SCROLL_EDGE));
      if (past !== 0) view.scrollTop += past / 3;
      show(landing(y));
      current.frame = requestAnimationFrame(next);
    };
    current.landing = landing;
    current.frame = requestAnimationFrame(next);
  };

  const events = {
    onDragStart: (
      { operation: { source, activatorEvent } }: DragStartEvent,
      manager: DragDropManager,
    ) => {
      const key = String(source?.id);
      const start = keys.indexOf(key);
      if (!source?.element || !scroller || start < 0) return;
      const { top, height } = source.element.getBoundingClientRect();
      grab.current = { manager, row: source.element, top };
      setHeld({ key, to: start });
      if (!(activatorEvent instanceof KeyboardEvent)) {
        follow(grab.current, scroller, start, height);
      }
    },
    onDragEnd: ({ nativeEvent, canceled }: DragEndEvent) => {
      const end = landed(nativeEvent);
      cancelAnimationFrame(grab.current?.frame ?? 0);
      grab.current = null;
      if (canceled || !end || end.from === end.to) return setHeld(null);
      // Together and at once: dnd-kit calls this in a transition, which React
      // may render after the move, and the list would show it applied twice.
      flushSync(() => {
        setHeld(null);
        setArranged({ ids: move(ids, end), keys: move(keys, end) });
        onMove(end.from, end.to);
      });
    },
  };
  return { drag, keys, events: { plugins, sensors, ...events } };
}

/** The id of the text that says how to move a row. */
const Help = createContext("");

/**
 * Holds a list whose rows can move. `lifted` draws the row picked up, which
 * follows the pointer above everything else. The list's own copy keeps its
 * place, so the drag outlives anything the list does to it.
 */
export function ReorderArea({
  events,
  lifted,
  children,
}: {
  events: ReturnType<typeof useRowReorder>["events"];
  lifted: ReactNode;
  children: ReactNode;
}) {
  const help = useId();
  return (
    <DragDropProvider {...events} modifiers={MODIFIERS}>
      <Help value={help}>{children}</Help>
      <p id={help} hidden>
        Press Space or Enter to pick up the song, then the up and down arrow keys to move it. Press
        Space or Enter again to drop it, or Escape to put it back.
      </p>
      <DragOverlay dropAnimation={null}>
        <div inert className="rounded-lg bg-background shadow-lg ring-1 ring-foreground/10">
          {lifted}
        </div>
      </DragOverlay>
    </DragDropProvider>
  );
}

interface HandleProps {
  /** The row's key, from `useRowReorder`. */
  id: string;
  /** The song's title, for screen readers. */
  label: string;
}

/** Tells dnd-kit about a row. Draws nothing, so it can come and go around the handle. */
function DraggableRow({
  id,
  label,
  handle,
}: HandleProps & { handle: RefObject<HTMLButtonElement | null> }) {
  const { ref, handleRef } = useDraggable({ id, data: { label } });
  useLayoutEffect(() => {
    handleRef(handle.current);
    ref(handle.current?.closest("li") ?? null);
  }, [handle, handleRef, ref]);
  return null;
}

/**
 * The grip that drags its row, which is the list item around it. A button, so
 * the keyboard reaches it.
 *
 * dnd-kit hears about the row once its grip is hovered or focused. Mounting a
 * row it knows costs more than the row itself, which a fast scroll through a
 * long playlist can't afford.
 */
export function ReorderHandle({
  className,
  ...row
}: HandleProps & { className?: string | undefined }) {
  const help = use(Help);
  const handle = useRef<HTMLButtonElement>(null);
  const [reached, setReached] = useState(false);
  const reach = () => setReached(true);
  return (
    <>
      <button
        ref={handle}
        type="button"
        aria-label={`Move ${row.label}`}
        aria-roledescription="reorder handle"
        aria-describedby={help}
        // At once, so a press right behind the pointer finds the row ready.
        onPointerEnter={() => flushSync(reach)}
        onFocus={reach}
        // A press that never moved must not count as a click on the row.
        onClick={(event) => event.stopPropagation()}
        className={cn(
          "grid h-full w-5 shrink-0 cursor-grab touch-none place-items-center rounded text-muted-foreground opacity-0 outline-none group-hover:opacity-100 focus-visible:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
          className,
        )}
      >
        <IconGripVertical size={14} stroke={1.75} />
      </button>
      {reached && <DraggableRow {...row} handle={handle} />}
    </>
  );
}
