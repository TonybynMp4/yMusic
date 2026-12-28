import { describe, expect, it } from "vitest";

import { accepted } from "./feedback.ts";

describe("accepted", () => {
  it("is false only when YouTube says it did not act on the token", () => {
    expect(accepted({ feedbackResponses: [{ isProcessed: true }] })).toBe(true);
    expect(accepted({ feedbackResponses: [{ isProcessed: false }] })).toBe(false);
    expect(accepted({})).toBe(true);
  });
});
