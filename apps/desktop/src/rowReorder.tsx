import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers";
import {
  Accessibility,
  Cursor,
  type DragDropManager,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
  Feedback,
  KeyboardSensor,
  PointerSensor,
  PreventSelection,
  Scroller,
} from "@dnd-kit/dom";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { IconGripVertical } from "@tabler/icons-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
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

/**
 * dnd-kit's own sortable plugins are left out, since a virtualized list mounts
 * only some of its rows. Its optimistic sorting numbers the mounted rows from
 * zero, and its keyboard moves stop at the last row in view when an arrow key
 * is held. The list reorders itself from `Drag`, and `stepTo` moves a row
 * from the keyboard.
 */
const SORTABLE_PLUGINS: [] = [];
/** How close to the list's top or bottom edge a drag starts scrolling it. */
const SCROLL_EDGE = 40;
/**
 * No row collides with the one dragged. dnd-kit measures the rows now and then,
 * so in a list that scrolls its answer can be many rows behind the pointer.
 */
const noCollision = () => null;
const MODIFIERS = [RestrictToVerticalAxis];

const labelOf = (source: { data: { label?: string } }) => source.data.label ?? "Song";

function createPlugins(rows: () => number, landed: () => Drag | null) {
  const place = (position: number) => `position ${position + 1} of ${rows()}`;
  return [
    Accessibility.configure({
      announcements: {
        dragstart({ operation: { source } }: DragStartEvent) {
          if (!isSortable(source)) return;
          return `Picked up ${labelOf(source)}, ${place(source.index)}.`;
        },
        dragover({ operation: { source, target } }: DragOverEvent) {
          if (!isSortable(source) || !isSortable(target) || source.id === target.id) return;
          return `${labelOf(source)} moved to ${place(target.index)}.`;
        },
        dragend({ operation: { source }, canceled }: DragEndEvent) {
          if (!isSortable(source)) return;
          return canceled
            ? `Move cancelled. ${labelOf(source)} is back at ${place(source.initialIndex)}.`
            : `Dropped ${labelOf(source)} at ${place(landed()?.to ?? source.index)}.`;
        },
      },
    }),
    Cursor,
    // Rows change places at once, so the one held by the keyboard does too.
    Feedback.configure({ keyboardTransition: null }),
    PreventSelection,
  ];
}

/**
 * dnd-kit scrolls a row into view when the keyboard picks it up, going by its
 * `offsetTop`. A virtualized row is placed with a transform, so that is always
 * zero, and the list jumped to its top. The row has focus, so it is in view.
 */
function createSensors(scroller: () => HTMLElement | null) {
  class RowKeyboardSensor extends KeyboardSensor {
    protected override handleStart(...start: Parameters<KeyboardSensor["handleStart"]>) {
      const list = scroller();
      const top = list?.scrollTop ?? 0;
      super.handleStart(...start);
      if (list) list.scrollTop = top;
    }
  }
  return [PointerSensor, RowKeyboardSensor];
}

/** Puts the row being dragged at `to`, once that row is there to swap with. */
async function moveTo({ actions, dragOperation, registry }: DragDropManager, to: number) {
  const next = [...registry.droppables].find((row) => isSortable(row) && row.index === to);
  if (!next) return;
  // Resolves once the list has rendered in its new order.
  await actions.setDropTarget(next.id);
  // So that going back onto the same row counts as a new target.
  if (dragOperation.source) await actions.setDropTarget(dragOperation.source.id);
}

/** Moves the row held by the keyboard to `to`, and keeps it in view. */
async function stepTo(manager: DragDropManager, to: number) {
  // The other rows are only there once the start of the drag has rendered.
  await manager.renderer.rendering;
  await moveTo(manager, to);
  const { source, shape } = manager.dragOperation;
  if (!source?.element || !shape) return;
  source.element.scrollIntoView({ block: "nearest" });
  const { top } = source.element.getBoundingClientRect();
  const by = { x: 0, y: top - shape.current.boundingRectangle.top };
  manager.actions.move({ by, propagate: false });
}

/**
 * Keeps the row being dragged under the pointer, and scrolls the list while the
 * pointer is held near its top or bottom edge or past it, faster the further it
 * goes. Returns what says where the pointer is, in rows moved.
 */
function followPointer(
  manager: DragDropManager,
  scroller: HTMLElement,
  rowHeight: number,
  onRow: (moved: number) => Promise<void> | undefined,
): () => number {
  const { status, position } = manager.dragOperation;
  const start = position.initial.y + scroller.scrollTop;
  const moved = () => Math.round((position.current.y + scroller.scrollTop - start) / rowHeight);
  let settled = true;
  const step = () => {
    if (!status.dragging || !scroller.isConnected) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    const pointer = position.current.y;
    const past =
      Math.min(0, pointer - (top + SCROLL_EDGE)) + Math.max(0, pointer - (bottom - SCROLL_EDGE));
    if (past !== 0) scroller.scrollTop += past / 3;
    if (settled) {
      settled = false;
      void Promise.resolve(onRow(moved())).finally(() => {
        settled = true;
      });
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return moved;
}

/**
 * Reordering rows by dragging their handle or from the keyboard, for the queue
 * and for your own playlists. The rows reorder as the drag goes, and the move
 * happens once, on release. Escape puts the row back.
 *
 * The list draws its rows in the order `drag` asks for (`sourceOf`), inside a
 * `ReorderArea`, with a `ReorderHandle` in each row that can move. `rows` is
 * how many can, from the top.
 */
export function useRowReorder(
  scroller: HTMLElement | null,
  rows: number,
  onMove: (from: number, to: number) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  // The same drag, for a release that comes before its last step has rendered.
  const latest = useRef<Drag | null>(null);
  const count = useStableHandler(() => rows);
  // How many rows the pointer has gone, or null when the keyboard drags.
  const pointed = useRef<(() => number) | null>(null);
  // The keyboard steps still to finish, taken one at a time.
  const steps = useRef({ waiting: 0, last: Promise.resolve() });

  const update = (next: Drag | null) => {
    latest.current = next;
    setDrag(next);
  };
  /** Where `from` lands after `moved` rows, among the rows that can move. */
  const landing = (from: number, moved: number) => Math.min(count() - 1, Math.max(0, from + moved));
  /** Where a release would drop the row. The rows may not have caught up with the pointer yet. */
  const landed = useStableHandler((): Drag | null => {
    const held = latest.current;
    return held && pointed.current
      ? { from: held.from, to: landing(held.from, pointed.current()) }
      : held;
  });
  const [plugins] = useState(() => createPlugins(count, landed));
  const list = useStableHandler(() => scroller);
  const [sensors] = useState(() => createSensors(list));

  const events = {
    onDragStart: (
      { operation: { source, activatorEvent } }: DragStartEvent,
      manager: DragDropManager,
    ) => {
      if (!isSortable(source)) return;
      const from = source.index;
      update({ from, to: from });
      // dnd-kit always has this one, and it would answer an arrow key by
      // scrolling the list instead of moving the row.
      manager.registry.plugins.get(Scroller)?.disable();
      pointed.current = null;
      if (activatorEvent instanceof KeyboardEvent || !scroller || !source.element) return;
      pointed.current = followPointer(
        manager,
        scroller,
        source.element.getBoundingClientRect().height,
        (moved) => {
          const to = landing(from, moved);
          return to === latest.current?.to ? undefined : moveTo(manager, to);
        },
      );
    },
    onDragMove: (event: DragMoveEvent, manager: DragDropManager) => {
      const key = event.nativeEvent;
      if (!(key instanceof KeyboardEvent)) return;
      event.preventDefault();
      const step = Math.sign(event.by?.y ?? 0);
      const queue = steps.current;
      // A held key repeats faster than a slow render, and must not run on
      // after it is let go. Separate presses all count.
      if (step === 0 || (key.repeat && queue.waiting > 0)) return;
      queue.waiting += 1;
      queue.last = queue.last
        .then(() => {
          const held = latest.current;
          return held ? stepTo(manager, held.to + step) : undefined;
        })
        .finally(() => {
          queue.waiting -= 1;
        });
    },
    onDragOver: ({ operation: { target } }: DragOverEvent) => {
      const held = latest.current;
      if (held && isSortable(target) && target.index !== held.to) {
        update({ from: held.from, to: target.index });
      }
    },
    onDragEnd: ({ canceled }: DragEndEvent) => {
      const held = landed();
      // Together and at once: dnd-kit calls this in a transition, which React
      // may render after the move, and the list would show it applied twice.
      flushSync(() => {
        update(null);
        if (held && !canceled && held.to !== held.from) onMove(held.from, held.to);
      });
    },
  };
  return { drag, area: { dragging: drag !== null, events: { plugins, sensors, ...events } } };
}

/** Whether a row is being dragged, and the id of the text that says how to do it. */
const Reordering = createContext({ dragging: false, help: "" });

/**
 * Holds a list whose rows can move. `lifted` draws the row picked up, which
 * follows the pointer above everything else. The list's own copy keeps its
 * place, so the drag outlives anything the list does to it.
 */
export function ReorderArea({
  area,
  lifted,
  children,
}: {
  area: ReturnType<typeof useRowReorder>["area"];
  lifted: ReactNode;
  children: ReactNode;
}) {
  const { dragging, events } = area;
  const help = useId();
  const reordering = useMemo(() => ({ dragging, help }), [dragging, help]);
  return (
    <DragDropProvider {...events} modifiers={MODIFIERS}>
      <Reordering value={reordering}>{children}</Reordering>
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

interface SortableProps {
  /** The row's key, from `rowKeys`. */
  id: string;
  /** Where the row is drawn now, which a drag changes. */
  position: number;
  /** The song's title, for screen readers. */
  label: string;
}

/** Tells dnd-kit about a row. Draws nothing, so it can come and go around the handle. */
function SortableRow({
  id,
  position,
  label,
  handle,
}: SortableProps & { handle: RefObject<HTMLButtonElement | null> }) {
  const { ref, handleRef } = useSortable({
    id,
    index: position,
    data: { label },
    collisionDetector: noCollision,
    plugins: SORTABLE_PLUGINS,
    transition: null,
  });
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
 * dnd-kit hears about the row once its grip is hovered or focused, and about
 * the others while a drag lasts. Mounting a row it knows costs more than the
 * row itself, which a fast scroll through a long playlist can't afford.
 */
export function ReorderHandle({
  className,
  ...row
}: SortableProps & { className?: string | undefined }) {
  const { dragging, help } = use(Reordering);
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
      {(reached || dragging) && <SortableRow {...row} handle={handle} />}
    </>
  );
}
