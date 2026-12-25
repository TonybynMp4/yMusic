import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PREFS_KEY, readPrefs } from "./libraryPrefs.ts";

const fallback = { chip: "playlists", sort: "added", sorts: {}, layout: "grid" };

describe("readPrefs", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads back what was stored", () => {
    const prefs = { chip: "albums", sort: "title", sorts: { albums: "A to Z" }, layout: "list" };
    stored.set(PREFS_KEY, JSON.stringify(prefs));
    expect(readPrefs()).toEqual(prefs);
  });

  it.each([
    ["nothing stored", undefined],
    ["broken JSON", "{"],
    ["null", "null"],
    ["values it does not know", '{"chip":"podcasts","sort":1,"sorts":{"albums":2},"layout":"x"}'],
  ])("falls back on %s", (_, value) => {
    if (value !== undefined) stored.set(PREFS_KEY, value);
    expect(readPrefs()).toEqual(fallback);
  });
});
