// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";

import type { engine as realEngine } from "./engine.ts";
import { queryClient } from "./query.ts";
import { renderWithQuery } from "./testing.tsx";
import { SUPERMIX } from "./libraryPlaylists.ts";
import { reloadSupermix, useSupermix } from "./useSupermix.ts";

const engine = vi.hoisted(() => ({
  radioCover: vi.fn<(typeof realEngine)["radioCover"]>(),
}));
vi.mock("./engine.ts", () => ({ engine }));

const cover = { title: "My Supermix", subtitle: "Endless personalized music", thumbnails: [] };

beforeEach(() => {
  queryClient.clear();
  engine.radioCover.mockReset().mockResolvedValue(cover);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("My Supermix", () => {
  it("is a playlist card named by YouTube", async () => {
    const { result } = renderWithQuery(() => useSupermix("me"));
    await waitFor(() =>
      expect(result.current).toEqual({ kind: "playlist", id: SUPERMIX, ...cover }),
    );
    expect(engine.radioCover).toHaveBeenCalledWith(SUPERMIX);
  });

  it("is not asked for signed out, and goes on signing out", async () => {
    const { result, rerender } = renderWithQuery((account: string | null) => useSupermix(account), {
      initialProps: null as string | null,
    });
    expect(result.current).toBeNull();
    expect(engine.radioCover).not.toHaveBeenCalled();
    rerender("me");
    await waitFor(() => expect(result.current).not.toBeNull());
    rerender(null);
    expect(result.current).toBeNull();
  });

  it("stays out when YouTube has none, and comes in on a reload", async () => {
    engine.radioCover.mockResolvedValue(null);
    const { result } = renderWithQuery(() => useSupermix("me"));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(result.current).toBeNull();
    engine.radioCover.mockResolvedValue(cover);
    act(() => reloadSupermix());
    await waitFor(() => expect(result.current?.title).toBe("My Supermix"));
  });

  it("keeps the last one when a reload fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderWithQuery(() => useSupermix("me"));
    await waitFor(() => expect(result.current).not.toBeNull());
    engine.radioCover.mockRejectedValue(new Error("offline"));
    act(() => reloadSupermix());
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(result.current?.title).toBe("My Supermix");
  });
});
