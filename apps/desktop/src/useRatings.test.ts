// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { VideoId } from "@ymusic/core";

import type { engine as realEngine } from "./engine.ts";
import { RatingStore, useRatings } from "./useRatings.ts";

type Engine = typeof realEngine;
const engine = vi.hoisted(() => ({ rate: vi.fn<Engine["rate"]>() }));
vi.mock("./engine.ts", () => ({ engine }));

const song = "dQw4w9WgXcQ" as VideoId;

function render(initial: string | null) {
  return renderHook(({ account }: { account: string | null }) => useRatings(account), {
    initialProps: { account: initial },
  });
}

beforeEach(() => {
  localStorage.clear();
  engine.rate.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("useRatings", () => {
  it("gives ratingOf a new identity only when a rating changes", () => {
    const { result } = render("a");
    const first = result.current.ratingOf;
    act(() => result.current.learn(song, "none"));
    expect(result.current.ratingOf).toBe(first);
    act(() => result.current.learn(song, "dislike"));
    expect(result.current.ratingOf).not.toBe(first);
    expect(result.current.ratingOf(song)).toBe("dislike");
  });

  it("drops an answer for an account that was switched away from", () => {
    const { result, rerender } = render("a");
    const lateLearn = result.current.learn;
    rerender({ account: "b" });
    act(() => lateLearn(song, "dislike"));
    expect(result.current.ratingOf(song)).toBe("none");
    rerender({ account: "a" });
    expect(result.current.ratingOf(song)).toBe("none");
  });

  it("keeps an answer that comes before React subscribes", () => {
    const store = new RatingStore("a");
    store.learn(song, "dislike");
    expect(store.getRatingOf()(song)).toBe("dislike");
  });

  it("puts a rating back when YouTube refuses it", async () => {
    engine.rate.mockRejectedValue(new Error("offline"));
    const { result } = render("a");
    await act(async () => {
      await expect(result.current.rate(song, "like")).rejects.toThrow("offline");
    });
    expect(result.current.ratingOf(song)).toBe("none");
  });

  it("knows nothing while signed out", () => {
    const { result } = render(null);
    expect(result.current.ratingOf(song)).toBeNull();
  });

  it("syncs Liked Music in memory without writing to localStorage or changing identity on no-ops", () => {
    const other = "abc12345678" as VideoId;
    const { result } = render("a");
    act(() => result.current.syncLiked([song]));
    expect(result.current.ratingOf(song)).toBe("like");
    expect(localStorage.getItem("ymusic.ratings")).toBeNull();

    const afterFirst = result.current.ratingOf;
    act(() => result.current.syncLiked([song]));
    expect(result.current.ratingOf).toBe(afterFirst);

    act(() => result.current.syncLiked([song, other]));
    expect(result.current.ratingOf).not.toBe(afterFirst);
    expect(result.current.ratingOf(other)).toBe("like");
  });

  it("lets explicit unlikes, dislikes and learned unrated answers override synced Liked Music", async () => {
    const unliked = "unliked0001" as VideoId;
    const disliked = "disliked001" as VideoId;
    const cleared = "cleared0001" as VideoId;
    const { result } = render("a");

    act(() => result.current.learn(disliked, "dislike"));
    act(() => result.current.syncLiked([unliked, disliked, cleared]));
    expect(result.current.ratingOf(unliked)).toBe("like");
    expect(result.current.ratingOf(disliked)).toBe("dislike");

    await act(async () => {
      await result.current.rate(unliked, "none");
    });
    expect(result.current.ratingOf(unliked)).toBe("none");

    act(() => result.current.learn(cleared, "none"));
    expect(result.current.ratingOf(cleared)).toBe("none");

    // A stale LM snapshot arriving afterwards does not restore either one.
    act(() => result.current.syncLiked([unliked, disliked, cleared]));
    expect(result.current.ratingOf(unliked)).toBe("none");
    expect(result.current.ratingOf(disliked)).toBe("dislike");
    expect(result.current.ratingOf(cleared)).toBe("none");
  });

  it("restores a synced like when removing it fails", async () => {
    engine.rate.mockRejectedValue(new Error("offline"));
    const { result } = render("a");
    act(() => result.current.syncLiked([song]));
    expect(result.current.ratingOf(song)).toBe("like");

    await act(async () => {
      await expect(result.current.rate(song, "none")).rejects.toThrow("offline");
    });
    expect(result.current.ratingOf(song)).toBe("like");
  });

  it("reads a like stored in an earlier run as unrated once all of Liked Music lacks it", () => {
    const fresh = "fresh000001" as VideoId;
    localStorage.setItem(
      "ymusic.ratings",
      JSON.stringify({ account: "a", ratings: [[song, "like"]] }),
    );
    const { result } = render("a");
    expect(result.current.ratingOf(song)).toBe("like");

    // Partly loaded: the song may still be on a later page.
    act(() => result.current.syncLiked([], false));
    expect(result.current.ratingOf(song)).toBe("like");

    act(() => result.current.syncLiked([], true));
    expect(result.current.ratingOf(song)).toBe("none");

    // A like answered in this session stands, whatever the snapshot says.
    act(() => result.current.learn(fresh, "like"));
    act(() => result.current.syncLiked([], true));
    expect(result.current.ratingOf(fresh)).toBe("like");
  });
});
