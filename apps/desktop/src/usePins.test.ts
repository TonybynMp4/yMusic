// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { HomePage, TrackOrCard } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { queryClient } from "./query.ts";
import { renderWithQuery } from "./testing.tsx";
import { usePins } from "./usePins.ts";

const engine = vi.hoisted(() => ({ pin: vi.fn<(typeof realEngine)["pin"]>() }));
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

const KEY = ["home", "One", null];

function ids(title: string) {
  const home = queryClient.getQueryData<{ pages: HomePage[] }>(KEY);
  const found = home?.pages.flatMap((page) => page.shelves).find((s) => s.title === title);
  return found?.items.map((item) => (item.kind === "card" ? item.card.id : item.track.id));
}

const render = (account: string | null) =>
  renderWithQuery((props) => usePins(props.account), { initialProps: { account } });

beforeEach(() => {
  queryClient.clear();
  engine.pin.mockReset().mockResolvedValue(undefined);
  queryClient.setQueryData(KEY, {
    pages: [
      { shelves: [shelf("Albums for you", [album("c")])], chips: [], more: "token" },
      { shelves: [shelf("Listen again", [album("a"), album("b")])], chips: [], more: null },
    ],
    pageParams: [null, "token"],
  });
});

afterEach(cleanup);

describe("usePins", () => {
  it("pins with the item's own token, and shows it first in Listen again", async () => {
    const { result } = render("One");
    expect(result.current.pinned(album("b"))).toBe(false);
    await act(() => result.current.setPinned(album("b"), true));
    expect(engine.pin).toHaveBeenCalledWith("pin-b");
    expect(result.current.pinned(album("b"))).toBe(true);
    expect(ids("Listen again")).toEqual(["b", "a"]);
    expect(ids("Albums for you")).toEqual(["c"]);
    expect(queryClient.getQueryState(KEY)?.isInvalidated).toBe(true);
  });

  it("unpins, and leaves the item where it is until Home is fetched again", async () => {
    const { result } = render("One");
    await act(() => result.current.setPinned(album("b", true), false));
    expect(engine.pin).toHaveBeenCalledWith("unpin-b");
    expect(result.current.pinned(album("b", true))).toBe(false);
    expect(ids("Listen again")).toEqual(["a", "b"]);
  });

  it("changes nothing when YouTube refuses", async () => {
    engine.pin.mockRejectedValue(new Error("refused"));
    const { result } = render("One");
    await expect(result.current.setPinned(album("b"), true)).rejects.toThrow("refused");
    expect(result.current.pinned(album("b"))).toBe(false);
    expect(ids("Listen again")).toEqual(["a", "b"]);
  });

  it("offers nothing signed out, or for an item without tokens", () => {
    const bare: TrackOrCard = {
      kind: "card",
      card: { kind: "album", id: "x", title: "x", subtitle: null, thumbnails: [] },
    };
    expect(render("One").result.current.pinned(bare)).toBeNull();
    expect(render(null).result.current.pinned(album("a"))).toBeNull();
  });

  it("forgets one account's changes when another signs in, and on Refresh", async () => {
    const { result, rerender } = render("One");
    await act(() => result.current.setPinned(album("a"), true));
    act(() => result.current.forget());
    expect(result.current.pinned(album("a"))).toBe(false);
    await act(() => result.current.setPinned(album("a"), true));
    rerender({ account: "Two" });
    expect(result.current.pinned(album("a"))).toBe(false);
  });
});
