import { describe, expect, it, vi } from "vitest";

import { sortItems } from "./libraryItems.tsx";

vi.mock("./engine.ts", () => ({ engine: {} }));

const items = [
  { key: "a", title: "Song 10", added: 1 },
  { key: "b", title: "song 2", added: 3 },
  { key: "c", title: "Élan", added: 2 },
];
const keys = (sorted: { key: string }[]) => sorted.map((item) => item.key).join("");

describe("sortItems", () => {
  it("puts the newest first", () => {
    expect(keys(sortItems(items, "added", {}))).toBe("bca");
  });

  it("sorts titles as people read them, ignoring case and accents", () => {
    expect(keys(sortItems(items, "title", {}))).toBe("cba");
  });

  it("puts what has not played after what has, newest first", () => {
    expect(keys(sortItems(items, "played", { a: 5 }))).toBe("abc");
  });

  it("keeps pinned items in front", () => {
    expect(keys(sortItems(items, "added", {}, (item) => item.key === "a"))).toBe("abc");
  });
});
