// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { HomePage, Track, TrackOrCard } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { queryClient } from "./query.ts";
import { renderWithQuery } from "./testing.tsx";
import { clearBrowseCache } from "./useBrowse.ts";
import { refreshHome, useHome } from "./useHome.ts";
import { usePins, withAdded } from "./usePins.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({
  pin: vi.fn<Engine["pin"]>(),
  home: vi.fn<Engine["home"]>(),
  homeMore: vi.fn<Engine["homeMore"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

const album = (id: string, pinned = false): TrackOrCard => ({
  kind: "card",
  card: {
    kind: "album",
    id,
    title: id,
    subtitle: null,
    thumbnails: [],
    pin: { pinned, pinToken: `pin-${id}`, unpinToken: `unpin-${id}` },
  },
});

const shelf = (title: string, items: TrackOrCard[]) => ({
  title,
  strapline: null,
  layout: "cards" as const,
  items,
  more: null,
  playAll: false,
});

const track = (id: string): TrackOrCard => ({
  kind: "track",
  track: {
    id: `yt:${id}`,
    title: id,
    pin: { pinned: false, pinToken: `pin-${id}`, unpinToken: `unpin-${id}` },
  } as Track,
});

const names = (items: readonly TrackOrCard[]) =>
  items.map((item) => (item.kind === "card" ? item.card.id : item.track.id));

const home = (listenAgain: TrackOrCard[], more: string | null = null): HomePage => ({
  shelves: [shelf("Listen again", listenAgain)],
  chips: [],
  more,
});

/** The hooks as the app has them: Home on screen when `open`, and the pins. */
function render(account: string | null, open = true) {
  return renderWithQuery(
    (props) => {
      const shown = useHome(props.account, null, props.open);
      const pins = usePins(props.account);
      const first = shown.shelves?.[0];
      return { ...pins, shown, listenAgain: first && names(withAdded(first, pins.added)) };
    },
    { initialProps: { account, open } },
  );
}

/** With Home loaded, and the clock past it, so what follows comes later. */
async function loaded(account = "One") {
  const view = render(account);
  await vi.waitFor(() => expect(view.result.current.listenAgain).toBeDefined());
  later();
  return view;
}

let clock = 0;
const later = () => (clock += 1000);

beforeEach(() => {
  queryClient.clear();
  later();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  engine.pin.mockReset().mockResolvedValue(undefined);
  engine.home.mockReset().mockResolvedValue(home([album("a"), album("b")]));
  engine.homeMore.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("usePins", () => {
  it("pins with the item's own token, and shows it first in Listen again and the sidebar", async () => {
    engine.home.mockResolvedValue(home([album("a", true), album("b")]));
    const { result } = await loaded();
    expect(result.current.pinned(album("b"))).toBe(false);
    await act(() => result.current.setPinned(album("b"), true));
    expect(engine.pin).toHaveBeenCalledWith("pin-b");
    expect(result.current.pinned(album("b"))).toBe(true);
    expect(result.current.listenAgain).toEqual(["b", "a"]);
    expect(result.current.cards.map((card) => card.id)).toEqual(["b", "a"]);
  });

  it("keeps songs out of the sidebar", async () => {
    const { result } = await loaded();
    await act(() => result.current.setPinned(track("s"), true));
    expect(result.current.listenAgain).toEqual(["yt:s", "a", "b"]);
    expect(result.current.cards).toEqual([]);
  });

  it("unpins, and leaves the item in Listen again until Home is fetched again", async () => {
    engine.home.mockResolvedValue(home([album("a"), album("b", true)]));
    const { result } = await loaded();
    expect(result.current.cards.map((card) => card.id)).toEqual(["b"]);
    await act(() => result.current.setPinned(album("b", true), false));
    expect(engine.pin).toHaveBeenCalledWith("unpin-b");
    expect(result.current.pinned(album("b", true))).toBe(false);
    expect(result.current.cards).toEqual([]);
    expect(result.current.listenAgain).toEqual(["a", "b"]);
  });

  it("changes nothing when YouTube refuses", async () => {
    engine.pin.mockRejectedValue(new Error("refused"));
    const { result } = await loaded();
    await expect(result.current.setPinned(album("b"), true)).rejects.toThrow("refused");
    expect(result.current.pinned(album("b"))).toBe(false);
    expect(result.current.listenAgain).toEqual(["a", "b"]);
  });

  it("offers nothing signed out, or for an item without tokens", () => {
    const bare: TrackOrCard = {
      kind: "card",
      card: { kind: "album", id: "x", title: "x", subtitle: null, thumbnails: [] },
    };
    expect(render("One", false).result.current.pinned(bare)).toBeNull();
    expect(render(null, false).result.current.pinned(album("a"))).toBeNull();
  });

  it("keeps a pin on Refresh, and follows what a Home asked for since says", async () => {
    const { result } = await loaded();
    await act(() => result.current.setPinned(album("a"), true));
    later();
    // The new Home leaves it out: a page from before the pin must not win.
    engine.home.mockResolvedValue(home([album("b")]));
    act(() => refreshHome());
    await vi.waitFor(() => expect(result.current.listenAgain).toEqual(["a", "b"]));
    expect(result.current.pinned(album("a"))).toBe(true);
    // Unpinned on the phone since, and "b" pinned there.
    later();
    engine.home.mockResolvedValue(home([album("a"), album("b", true)]));
    act(() => refreshHome());
    await vi.waitFor(() => expect(result.current.pinned(album("a", true))).toBe(false));
    expect(result.current.pinned(album("b"))).toBe(true);
    expect(result.current.cards.map((card) => card.id)).toEqual(["b"]);
  });

  it("keeps a pin made while more of Home loads, and still fetches Home when next opened", async () => {
    engine.home.mockResolvedValue(home([album("a"), album("b")], "token"));
    let answer: (page: HomePage) => void = () => {};
    engine.homeMore.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result, unmount } = await loaded();
    act(() => result.current.shown.loadMore());
    await vi.waitFor(() => expect(engine.homeMore).toHaveBeenCalled());
    await act(() => result.current.setPinned(album("b"), true));
    act(() => answer({ shelves: [], chips: [], more: null }));
    await vi.waitFor(() => expect(result.current.shown.hasMore).toBe(false));
    expect(result.current.listenAgain).toEqual(["b", "a"]);
    expect(engine.home).toHaveBeenCalledTimes(1);

    later();
    unmount();
    render("One");
    await vi.waitFor(() => expect(engine.home).toHaveBeenCalledTimes(2));
  });

  it("follows a pin made elsewhere on Refresh, with Home not on screen", async () => {
    const { result, rerender } = await loaded();
    rerender({ account: "One", open: false });
    later();
    engine.home.mockResolvedValue(home([album("a", true)]));
    act(() => refreshHome());
    await vi.waitFor(() => expect(result.current.cards.map((card) => card.id)).toEqual(["a"]));
  });

  it("refreshes even while more of Home was still loading in the background", async () => {
    engine.home.mockResolvedValue(home([album("a")], "token"));
    engine.homeMore.mockReturnValue(new Promise(() => {}));
    const { result, rerender } = await loaded();
    act(() => result.current.shown.loadMore());
    await vi.waitFor(() => expect(engine.homeMore).toHaveBeenCalled());
    rerender({ account: "One", open: false });
    later();
    engine.home.mockResolvedValue(home([album("a", true)]));
    act(() => refreshHome());
    await vi.waitFor(() => expect(result.current.cards.map((card) => card.id)).toEqual(["a"]));
  });

  it("has Home fetched when next opened after the cache is cleared", async () => {
    const { rerender } = await loaded();
    rerender({ account: "One", open: false });
    clearBrowseCache();
    later();
    rerender({ account: "One", open: true });
    await vi.waitFor(() => expect(engine.home).toHaveBeenCalledTimes(2));
  });

  it("takes a deleted playlist off the sidebar for good", async () => {
    const list = album("p", true);
    if (list.kind === "card") list.card.kind = "playlist";
    engine.home.mockResolvedValue(home([list]));
    const { result } = await loaded();
    expect(result.current.cards).toHaveLength(1);
    act(() => result.current.deleted("p"));
    expect(result.current.cards).toEqual([]);
  });

  it("starts with nothing changed for another account", async () => {
    const { result, rerender } = await loaded();
    await act(() => result.current.setPinned(album("c"), true));
    rerender({ account: "Two", open: false });
    expect(result.current.pinned(album("c"))).toBe(false);
    expect(result.current.cards).toEqual([]);
  });
});
