// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Track, TrackId } from "@ymusic/core";
import { type ComponentProps, StrictMode, useEffect, useState } from "react";

import { InteractionsProvider } from "./Interactions.tsx";
import { queryClient } from "./query.ts";
import { positionOf, rowKeys, sourceOf } from "./rowReorder.tsx";
import { ScrollParent } from "./scroll.ts";
import { TrackList } from "./TrackList.tsx";

vi.mock("./engine.ts", () => ({ engine: {} }));

const ROW = 48;
const VIEW = 480;

/**
 * jsdom lays nothing out, so the list is given the layout it has in the app:
 * rows of one height down a scroller 480 px tall.
 */
function layOut() {
  const rect = (top: number, height: number) => new DOMRect(0, top, 300, height);
  const rowTop = (row: Element) => {
    const shift = /translateY\((-?[\d.]+)px\)/.exec((row as HTMLElement).style.transform)?.[1];
    const place = shift ? Number(shift) : [...row.parentElement!.children].indexOf(row) * ROW;
    return place - screen.getByTestId("scroller").scrollTop;
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches("[data-testid=scroller]")) return rect(0, VIEW);
    const row = this.closest("li");
    return row ? rect(rowTop(row), ROW) : rect(0, ROW);
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VIEW);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
  // jsdom would scroll past either end.
  const scrolled = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return scrolled.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
    this: Element,
    top: number,
  ) {
    const height = screen.getAllByRole("listitem").length * ROW;
    const content = Number.parseFloat(this.querySelector("ul")?.style.height ?? "") || height;
    scrolled.set(this, Math.max(0, Math.min(top, content - VIEW)));
  });
  // Scrolls as far as it must to show the whole row.
  Element.prototype.scrollIntoView = function (this: Element) {
    const scroller = screen.getByTestId("scroller");
    const top = rowTop(this);
    if (top < 0) scroller.scrollTop += top;
    else if (top + ROW > VIEW) scroller.scrollTop += top + ROW - VIEW;
    fireEvent.scroll(scroller);
  };
}

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const track = (index: number) =>
  ({
    id: `yt:${index}` as TrackId,
    title: `Song ${index + 1}`,
    artists: [],
    album: null,
    albumId: null,
    durationMs: 1000,
    thumbnails: [],
    isExplicit: false,
    year: null,
    availability: "available",
  }) as unknown as Track;

const interactions = { ratingOf: () => null } as unknown as ComponentProps<
  typeof InteractionsProvider
>["value"];

const onMove = vi.fn<(from: number, to: number) => void>();
/** Changes the list from outside, as a shuffle or a reload does. */
let change: (songs: number[] | null) => void;

function Playlist({ count, editable }: { count: number; editable: boolean }) {
  const [tracks, setTracks] = useState(() => Array.from({ length: count }, (_, i) => track(i)));
  const [open, setOpen] = useState(true);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  useEffect(() => {
    change = (songs) =>
      act(() => (songs ? setTracks(songs.map((song) => track(song - 1))) : setOpen(false)));
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <InteractionsProvider value={interactions}>
        <div ref={setScroller} data-testid="scroller" style={{ overflowY: "auto" }}>
          <ScrollParent value={scroller}>
            {scroller && open && (
              <TrackList
                tracks={tracks}
                currentId={null}
                playing={false}
                onPlay={() => {}}
                onToggle={() => {}}
                editing={
                  editable
                    ? {
                        onRemove: () => {},
                        onMove: (from, to) => {
                          onMove(from, to);
                          setTracks(tracks.toSpliced(from, 1).toSpliced(to, 0, tracks[from]!));
                        },
                      }
                    : undefined
                }
              />
            )}
          </ScrollParent>
        </div>
      </InteractionsProvider>
    </QueryClientProvider>
  );
}

const show = (count: number, editable = true) =>
  render(
    <StrictMode>
      <Playlist count={count} editable={editable} />
    </StrictMode>,
  );

/** Lets a drag take its next steps, which it spreads over a few frames. */
const settle = (ms = 40) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
/** The handle in the list, not the one on the copy that follows the pointer. */
const handle = (song: number) =>
  document.querySelector<HTMLElement>(`li button[aria-label="Move Song ${song}"]`)!;
/** The songs in the order the list draws them, by number. */
const order = () =>
  [...screen.getByTestId("scroller").querySelectorAll("li")]
    .map((row) => ({
      top: row.getBoundingClientRect().top,
      song: Number(/Move Song (\d+)/.exec(row.querySelector("button")!.ariaLabel!)?.[1]),
    }))
    .toSorted((a, b) => a.top - b.top)
    .map((row) => row.song);
const said = () => document.querySelector("[role=status]")?.textContent;

async function press(code: string, repeat = false) {
  const target = document.activeElement ?? document.body;
  fireEvent.keyDown(target, { code, key: code === "Space" ? " " : code, repeat });
  await settle();
}
async function pickUp(song: number) {
  act(() => handle(song).focus());
  await settle();
  await press("Space");
}

const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: 10 };
async function grab(song: number, button = 0) {
  const grip = handle(song);
  const { top } = grip.getBoundingClientRect();
  fireEvent.pointerEnter(grip, pointer);
  await settle();
  fireEvent.pointerDown(grip, { ...pointer, button, clientY: top + ROW / 2 });
  await settle();
  return top + ROW / 2;
}
async function dragTo(clientY: number) {
  fireEvent.pointerMove(document, { ...pointer, clientY });
  await settle();
}
async function release(clientY: number) {
  fireEvent.pointerUp(document, { ...pointer, clientY });
  await settle();
}

beforeEach(() => {
  onMove.mockReset();
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  Element.prototype.getAnimations = () => [];
  document.getAnimations = () => [];
  layOut();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a drag held over another row", () => {
  it("shows every row once, with the dragged one where it would land", () => {
    const drawn = (from: number, to: number) =>
      [0, 1, 2, 3, 4].map((p) => sourceOf(p, { from, to }));
    expect(drawn(1, 3)).toEqual([0, 2, 3, 1, 4]);
    expect(drawn(3, 1)).toEqual([0, 3, 1, 2, 4]);
    expect(drawn(2, 2)).toEqual([0, 1, 2, 3, 4]);
  });

  it("finds where a row is drawn from where it is in the list", () => {
    for (const drag of [{ from: 1, to: 3 }, { from: 3, to: 0 }, null]) {
      for (const source of [0, 1, 2, 3, 4]) {
        expect(sourceOf(positionOf(source, drag), drag)).toBe(source);
      }
    }
  });
});

describe("rowKeys", () => {
  it("tells copies of the same song apart", () => {
    expect(rowKeys(["a", "b", "a", "a"])).toEqual(["a", "b", "a#1", "a#2"]);
  });
});

describe("reordering from the keyboard", () => {
  it("moves a song a row at a time and tells screen readers", async () => {
    show(6);
    await pickUp(2);
    expect(said()).toBe("Picked up Song 2, position 2 of 6.");
    await press("ArrowDown");
    await press("ArrowDown");
    expect(order()).toEqual([1, 3, 4, 2, 5, 6]);
    expect(onMove).not.toHaveBeenCalled();
    await settle(600);
    expect(said()).toBe("Song 2 moved to position 4 of 6.");
    await press("Space");
    expect(onMove.mock.calls).toEqual([[1, 3]]);
    expect(order()).toEqual([1, 3, 4, 2, 5, 6]);
    expect(said()).toBe("Dropped Song 2 at position 4 of 6.");
    expect(document.activeElement).toBe(handle(2));
  });

  it("goes back over a row it has just passed", async () => {
    show(6);
    await pickUp(3);
    for (const key of ["ArrowDown", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"])
      await press(key);
    await press("Enter");
    expect(onMove.mock.calls).toEqual([[2, 3]]);
  });

  it("counts every press, even faster than the list can follow", async () => {
    show(8);
    await pickUp(1);
    for (let i = 0; i < 4; i++)
      fireEvent.keyDown(handle(1), { code: "ArrowDown", key: "ArrowDown" });
    for (let i = 0; i < 4; i++) await settle();
    await press("Space");
    expect(onMove.mock.calls).toEqual([[0, 4]]);
  });

  it("puts the song back on Escape", async () => {
    show(6);
    await pickUp(5);
    await press("ArrowUp");
    await press("ArrowUp");
    expect(order()).toEqual([1, 2, 5, 3, 4, 6]);
    await press("Escape");
    expect(order()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(onMove).not.toHaveBeenCalled();
    expect(said()).toBe("Move cancelled. Song 5 is back at position 5 of 6.");
    expect(document.activeElement).toBe(handle(5));
  });

  it("stops at both ends of the list", async () => {
    show(3);
    await pickUp(2);
    for (let i = 0; i < 3; i++) await press("ArrowUp");
    expect(order()).toEqual([2, 1, 3]);
    for (let i = 0; i < 5; i++) await press("ArrowDown");
    expect(order()).toEqual([1, 3, 2]);
    await press("Space");
    expect(onMove.mock.calls).toEqual([[1, 2]]);
  });

  it("scrolls a long list along with the song", async () => {
    show(200);
    await pickUp(9);
    for (let i = 0; i < 5; i++) await press("ArrowDown", i > 0);
    expect(screen.getByTestId("scroller").scrollTop).toBe(14 * ROW - VIEW);
    await press("Space");
    expect(onMove.mock.calls).toEqual([[8, 13]]);
    // Picking a song up leaves the list where it is.
    await press("Space");
    expect(screen.getByTestId("scroller").scrollTop).toBe(14 * ROW - VIEW);
    await press("Escape");
  });

  it("counts presses made right before the drop", async () => {
    show(8);
    await pickUp(1);
    for (const code of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Space"])
      fireEvent.keyDown(handle(1), { code, key: code === "Space" ? " " : code });
    await settle();
    expect(onMove.mock.calls).toEqual([[0, 4]]);
  });

  it("holds on to the song when the key that picked it up stays down", async () => {
    show(4);
    await pickUp(2);
    await press("Space", true);
    await press("ArrowDown");
    expect(order()).toEqual([1, 3, 2, 4]);
    await press("Space");
    await press("Space", true);
    expect(onMove.mock.calls).toEqual([[1, 2]]);
    expect(said()).toBe("Dropped Song 2 at position 3 of 4.");
  });

  it("moves the song even when it was scrolled out of the list", async () => {
    show(200);
    await pickUp(5);
    const scroller = screen.getByTestId("scroller");
    act(() => {
      scroller.scrollTop = 100 * ROW;
      fireEvent.scroll(scroller);
    });
    await settle();
    await press("ArrowDown");
    await press("Space");
    expect(onMove.mock.calls).toEqual([[4, 5]]);
    expect(scroller.scrollTop).toBe(5 * ROW);
  });

  it("moves the same song when the list changes under it", async () => {
    show(5);
    await pickUp(2);
    await press("ArrowDown");
    change([4, 1, 5, 2, 3]);
    await press("Space");
    expect(onMove.mock.calls).toEqual([[3, 2]]);
  });

  it("lets go when the song leaves the list", async () => {
    show(6);
    await pickUp(6);
    change([1, 2, 3]);
    await settle();
    expect(order()).toEqual([1, 2, 3]);
    expect(said()).toBe("Move cancelled.");
    await press("Space");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("keeps the focus on the copy that moved past another", async () => {
    show(4);
    change([1, 2, 1, 4]);
    const second = document.querySelectorAll<HTMLElement>("li button[aria-label^=Move]")[2]!;
    act(() => second.focus());
    await settle();
    for (const key of ["Space", "ArrowUp", "ArrowUp", "Space"]) await press(key);
    expect(onMove.mock.calls).toEqual([[2, 0]]);
    expect(order()).toEqual([1, 1, 2, 4]);
    expect(document.activeElement).toBe(document.querySelector("li button[aria-label^=Move]"));
    expect(document.activeElement).toBe(second);
  });

  it("leaves the song where it was when the list closes mid-move", async () => {
    show(6);
    await pickUp(2);
    await press("ArrowDown");
    cleanup();
    await settle();
    expect(onMove).not.toHaveBeenCalled();
  });
});

describe("reordering with the pointer", () => {
  it("reorders as it goes and moves once, on release", async () => {
    show(6);
    const y = await grab(2);
    await dragTo(y + ROW);
    await dragTo(y + 2 * ROW);
    expect(order()).toEqual([1, 3, 4, 2, 5, 6]);
    expect(onMove).not.toHaveBeenCalled();
    await release(y + 2 * ROW);
    expect(onMove.mock.calls).toEqual([[1, 3]]);
  });

  it("moves nothing when released where it started", async () => {
    show(6);
    const y = await grab(2);
    await dragTo(y + ROW);
    await dragTo(y);
    await release(y);
    expect(onMove).not.toHaveBeenCalled();
    expect(order()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("puts the song back on Escape", async () => {
    show(6);
    const y = await grab(2);
    await dragTo(y + 2 * ROW);
    await press("Escape");
    await release(y + 2 * ROW);
    expect(onMove).not.toHaveBeenCalled();
    expect(order()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("only drags with the main button", async () => {
    show(6);
    const y = await grab(2, 2);
    await dragTo(y + 2 * ROW);
    expect(order()).toEqual([1, 2, 3, 4, 5, 6]);
    await release(y + 2 * ROW);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("stops at the ends however far the pointer goes", async () => {
    show(4);
    const y = await grab(3);
    await dragTo(y - 900);
    expect(order()).toEqual([3, 1, 2, 4]);
    await dragTo(y + 900);
    expect(order()).toEqual([1, 2, 4, 3]);
    await release(y + 900);
    expect(onMove.mock.calls).toEqual([[2, 3]]);
  });

  it("scrolls near an edge, faster closer to it, and drops under the pointer", async () => {
    show(200);
    const scroller = screen.getByTestId("scroller");
    const y = await grab(5);
    const scrolled = async (clientY: number) => {
      await dragTo(clientY);
      const before = scroller.scrollTop;
      await settle(200);
      return scroller.scrollTop - before;
    };
    expect(await scrolled(VIEW / 2)).toBe(0);
    const near = await scrolled(VIEW - 30);
    const nearer = await scrolled(VIEW - 3);
    expect(near).toBeGreaterThan(0);
    expect(nearer).toBeGreaterThan(near * 1.5);
    await release(VIEW - 3);
    const landed = 4 + Math.round((VIEW - 3 + scroller.scrollTop - y) / ROW);
    expect(onMove.mock.calls).toEqual([[4, landed]]);
  });

  it("lands under the pointer when flicked and let go at once", async () => {
    show(6);
    const y = await grab(2);
    fireEvent.pointerMove(document, { ...pointer, clientY: y + 2 * ROW });
    await release(y + 2 * ROW);
    expect(onMove.mock.calls).toEqual([[1, 3]]);
    expect(said()).toBe("Dropped Song 2 at position 4 of 6.");
  });

  it("stops scrolling when the list closes mid-drag", async () => {
    show(200);
    const scroller = screen.getByTestId("scroller");
    await grab(5);
    await dragTo(VIEW - 3);
    change(null);
    const scrolled = vi.spyOn(scroller, "scrollTop", "set").mockClear();
    await settle(200);
    expect(scrolled).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
  });

  it("carries on when its row is scrolled out of the list", async () => {
    show(200);
    const scroller = screen.getByTestId("scroller");
    const y = await grab(3);
    await dragTo(y + 10);
    act(() => {
      scroller.scrollTop = 100 * ROW;
      fireEvent.scroll(scroller);
    });
    await dragTo(y + 5);
    await release(y);
    expect(onMove.mock.calls).toEqual([[2, 102]]);
  });
});

it("offers no handles on a list that can't be reordered", () => {
  show(6, false);
  expect(screen.queryByRole("button", { name: /^Move Song/ })).toBeNull();
});
