import { describe, expect, it } from "vitest";

import { formatBytes, plural } from "./format.ts";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [10_239, "10 KB"],
    [1024 * 1024 - 1, "1.0 MB"],
    [4.2 * 1024 * 1024, "4.2 MB"],
    [100 * 1024 * 1024, "100 MB"],
  ])("writes %d as %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe("plural", () => {
  it("picks the form for the count", () => {
    expect(plural(1, "image")).toBe("1 image");
    expect(plural(1200, "image")).toBe("1,200 images");
    expect(plural(0, "stream address", "stream addresses")).toBe("0 stream addresses");
  });
});
