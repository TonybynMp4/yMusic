// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import type { HomePage } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { queryClient } from "./query.ts";
import { renderWithQuery } from "./testing.tsx";
import { refreshHome, useHome } from "./useHome.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({
  home: vi.fn<Engine["home"]>(),
  homeMore: vi.fn<Engine["homeMore"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

function page(title: string, more: string | null = null): HomePage {
  const shelf = { title, strapline: null, layout: "cards", items: [], more: null, playAll: false };
  return { shelves: [shelf as never], chips: [{ title: "Relax", params: "relax" }], more };
}

const render = (account: string | null = null, enabled = true) =>
  renderWithQuery((props) => useHome(props.account, null, props.enabled), {
    initialProps: { account, enabled },
  });

const titles = (state: ReturnType<typeof useHome>) => state.shelves?.map((shelf) => shelf.title);

beforeEach(() => {
  queryClient.clear();
  engine.home.mockReset().mockResolvedValue(page("first", "token"));
  engine.homeMore.mockReset().mockResolvedValue(page("second"));
});

afterEach(cleanup);

describe("Home", () => {
  it("waits until it is known who is signed in", async () => {
    const { result, rerender } = render(null, false);
    expect(engine.home).not.toHaveBeenCalled();
    rerender({ account: "Someone", enabled: true });
    await waitFor(() => expect(titles(result.current)).toEqual(["first"]));
    expect(engine.home).toHaveBeenCalledTimes(1);
  });

  it("adds the next shelves after the first", async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(titles(result.current)).toEqual(["first", "second"]));
    expect(engine.homeMore).toHaveBeenCalledWith("token");
    expect(result.current.hasMore).toBe(false);
  });

  it("keeps the shelves when the next ones fail, and asks for them again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    engine.homeMore.mockRejectedValueOnce(new Error("offline"));
    const { result } = render();
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.moreFailed).toBe(true));
    expect(titles(result.current)).toEqual(["first"]);
    expect(result.current.error).toBeNull();

    act(() => result.current.loadMore());
    await waitFor(() => expect(titles(result.current)).toEqual(["first", "second"]));
    expect(result.current.moreFailed).toBe(false);
  });

  it("says why the first page failed, and retries it", async () => {
    engine.home.mockRejectedValueOnce(new Error("offline"));
    const { result } = render();
    await waitFor(() => expect(result.current.error).toBe("offline"));
    act(() => result.current.retry());
    await waitFor(() => expect(titles(result.current)).toEqual(["first"]));
    expect(result.current.error).toBeNull();
  });

  it("keeps one account's Home apart from another's", async () => {
    const { result, rerender } = render("One");
    await waitFor(() => expect(titles(result.current)).toEqual(["first"]));
    engine.home.mockResolvedValue(page("other"));
    rerender({ account: "Two", enabled: true });
    expect(result.current.shelves).toBeNull();
    await waitFor(() => expect(titles(result.current)).toEqual(["other"]));
  });

  it("says when the shelves are being fetched again, so the end counts as reached after", async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    expect(result.current.refetching).toBe(false);
    let answer: (page: HomePage) => void = () => {};
    engine.home.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    act(() => refreshHome());
    await waitFor(() => expect(result.current.refetching).toBe(true));
    act(() => result.current.loadMore());
    expect(engine.homeMore).not.toHaveBeenCalled();
    act(() => answer(page("newer", "token")));
    await waitFor(() => expect(result.current.refetching).toBe(false));
    act(() => result.current.loadMore());
    await waitFor(() => expect(titles(result.current)).toEqual(["newer", "second"]));
  });

  it("refreshes what is on screen", async () => {
    const { result } = render();
    await waitFor(() => expect(titles(result.current)).toEqual(["first"]));
    engine.home.mockResolvedValue(page("newer"));
    act(() => refreshHome());
    await waitFor(() => expect(titles(result.current)).toEqual(["newer"]));
  });
});
