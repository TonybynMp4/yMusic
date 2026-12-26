// @vitest-environment jsdom
import type { UIEvent as ReactUIEvent } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { View } from "./useBrowse.ts";
import { useBackShortcuts, useViewHistory } from "./useViewHistory.ts";

vi.mock("./engine.ts", () => ({ engine: {} }));

const album: View = { kind: "album", id: "MPRE1" };
const playlist: View = { kind: "playlist", id: "PL1" };
const settings: View = { kind: "settings", id: "" };

/** Runs when the page's content changes size. */
let resized = () => {};
const disconnect = vi.fn<() => void>();

beforeEach(() => {
  disconnect.mockReset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A scroll area that goes no further than `max`, as a page still loading does. */
function scrollArea(max: number) {
  const area = document.createElement("div");
  area.append(document.createElement("div"));
  const limit = { max };
  area.scrollTo = ((to: ScrollToOptions) => {
    area.scrollTop = Math.min(to.top ?? 0, limit.max);
  }) as typeof area.scrollTo;
  return { area, limit };
}

function render() {
  const { result } = renderHook(() => useViewHistory());
  const scrollTo = (area: HTMLElement, top: number) => {
    area.scrollTop = top;
    act(() => result.current.onScroll({ target: area } as unknown as ReactUIEvent));
  };
  return { result, scrollTo };
}

describe("useViewHistory", () => {
  it("starts on search, and Back stops there", () => {
    const { result } = render();
    act(() => result.current.back());
    expect(result.current).toMatchObject({ view: null, depth: 0 });
  });

  it("goes back through every move", () => {
    const { result } = render();
    act(() => result.current.go(album));
    act(() => result.current.go(null));
    expect(result.current).toMatchObject({ view: null, depth: 2 });
    act(() => result.current.back());
    expect(result.current).toMatchObject({ view: album, depth: 1 });
  });

  it("does not push the page you are already on", () => {
    const { result } = render();
    act(() => result.current.go({ ...album }));
    act(() => result.current.go({ ...album }));
    expect(result.current.depth).toBe(1);
  });

  it("keeps the last 50 pages", () => {
    const { result } = render();
    for (let i = 0; i < 60; i++) act(() => result.current.go({ kind: "album", id: `MPRE${i}` }));
    expect(result.current.depth).toBe(49);
    expect(result.current.view).toMatchObject({ id: "MPRE59" });
  });

  it("lands where you left a page, and at the top of a new one", () => {
    const { result, scrollTo } = render();
    const { area } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    act(() => result.current.go(album));
    scrollTo(area, 400);
    act(() => result.current.go(settings));
    expect(area.scrollTop).toBe(0);
    act(() => result.current.back());
    expect(area.scrollTop).toBe(400);
  });

  it("keeps each page's offset once the oldest pages drop off", () => {
    const { result, scrollTo } = render();
    const { area } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    for (let i = 0; i < 60; i++) act(() => result.current.go({ kind: "album", id: `MPRE${i}` }));
    scrollTo(area, 400);
    act(() => result.current.go(settings));
    expect(area.scrollTop).toBe(0);
    scrollTo(area, 200);
    act(() => result.current.go(album));
    expect(area.scrollTop).toBe(0);
    act(() => result.current.back());
    expect(area.scrollTop).toBe(200);
    act(() => result.current.back());
    expect(area.scrollTop).toBe(400);
  });

  it("scrolls on as a page still loading grows, until it is reached", () => {
    const { result, scrollTo } = render();
    const { area, limit } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    act(() => result.current.go(album));
    scrollTo(area, 400);
    act(() => result.current.go(settings));
    limit.max = 100;
    act(() => result.current.back());
    expect(area.scrollTop).toBe(100);
    limit.max = 1000;
    resized();
    expect(area.scrollTop).toBe(400);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("leaves the page alone once the user scrolls it", () => {
    const { result, scrollTo } = render();
    const { area, limit } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    act(() => result.current.go(album));
    scrollTo(area, 400);
    act(() => result.current.go(settings));
    limit.max = 100;
    act(() => result.current.back());
    area.scrollTop = 30;
    limit.max = 1000;
    resized();
    expect(area.scrollTop).toBe(30);
  });

  it("takes a deleted playlist out, and joins the visits around it", () => {
    const { result } = render();
    act(() => result.current.go(album));
    act(() => result.current.go(playlist));
    act(() => result.current.go(album));
    act(() => result.current.go(playlist));
    act(() => result.current.removePlaylist("PL1"));
    expect(result.current).toMatchObject({ view: album, depth: 1 });
    act(() => result.current.back());
    expect(result.current).toMatchObject({ view: null, depth: 0 });
  });

  it("keeps the other pages' offsets when a playlist is taken out", () => {
    const { result, scrollTo } = render();
    const { area } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    act(() => result.current.go(playlist));
    scrollTo(area, 100);
    act(() => result.current.go(album));
    scrollTo(area, 400);
    act(() => result.current.go(settings));
    act(() => result.current.removePlaylist("PL1"));
    act(() => result.current.back());
    expect(result.current).toMatchObject({ view: album, depth: 1 });
    expect(area.scrollTop).toBe(400);
  });

  it("does not move the page on screen when it joins an earlier visit", () => {
    const { result, scrollTo } = render();
    const { area } = scrollArea(1000);
    act(() => result.current.setViewport(area));
    act(() => result.current.go(album));
    scrollTo(area, 100);
    act(() => result.current.go(playlist));
    act(() => result.current.go(album));
    scrollTo(area, 400);
    act(() => result.current.removePlaylist("PL1"));
    expect(result.current).toMatchObject({ view: album, depth: 1 });
    expect(area.scrollTop).toBe(400);
  });
});

describe("useBackShortcuts", () => {
  it("goes back on the mouse's back button and Alt+Left only", () => {
    const back = vi.fn<() => void>();
    renderHook(() => useBackShortcuts(back));
    window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(back).not.toHaveBeenCalled();
    window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true }));
    expect(back).toHaveBeenCalledTimes(2);
  });
});
