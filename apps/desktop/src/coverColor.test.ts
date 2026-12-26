import { describe, expect, it } from "vitest";

import { glow, vividColor } from "./coverColor.ts";

const pixels = (...rgb: [number, number, number][]) => rgb.flatMap(([r, g, b]) => [r, g, b, 255]);

describe("vividColor", () => {
  it("leans to the vivid pixels over the grey ones", () => {
    const [r, g, b] = vividColor(pixels([220, 30, 30], [128, 128, 128], [120, 120, 120]))!;
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(60);
    expect(b).toBeLessThan(60);
  });

  it("still averages art with no colour", () => {
    expect(vividColor(pixels([100, 100, 100], [140, 140, 140]))).toEqual([120, 120, 120]);
  });

  it("has nothing to say about no pixels", () => {
    expect(vividColor([])).toBeNull();
  });
});

describe("glow", () => {
  it("brightens a dark colour and keeps its hue", () => {
    const [r, g, b] = glow([41, 60, 101]);
    expect(b).toBe(210);
    expect(r).toBeLessThan(g);
    expect(g).toBeLessThan(b);
    expect(r).toBeLessThan(120);
  });

  it("keeps grey grey", () => {
    expect(glow([93, 93, 95])).toEqual([210, 210, 210]);
    expect(glow([0, 0, 0])).toEqual([210, 210, 210]);
  });
});
