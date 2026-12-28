import { describe, expect, it } from "vitest";

import { headerPin } from "./browse/page.ts";
import { accepted } from "./pins.ts";

describe("accepted", () => {
  it("is false only when YouTube says it did not act on the token", () => {
    expect(accepted({ feedbackResponses: [{ isProcessed: true }] })).toBe(true);
    expect(accepted({ feedbackResponses: [{ isProcessed: false }] })).toBe(false);
    expect(accepted({})).toBe(true);
  });
});

describe("headerPin", () => {
  const items = [
    {
      type: "ToggleMenuServiceItem",
      icon_type: "KEEP",
      default_endpoint: { payload: { feedbackToken: "pin-it" } },
      toggled_endpoint: { payload: { feedbackToken: "unpin-it" } },
    },
  ];
  const pin = { pinned: false, pinToken: "pin-it", unpinToken: "unpin-it" };

  it("reads an album's or playlist's menu among its buttons, and an artist's own", () => {
    expect(headerPin({ buttons: [{ type: "ToggleButton" }, { type: "Menu", items }] })).toEqual(
      pin,
    );
    expect(headerPin({ menu: { items } })).toEqual(pin);
  });

  it("is undefined when there is nothing to pin with", () => {
    expect(headerPin({})).toBeUndefined();
    const signedOut = [{ ...items[0], default_endpoint: { payload: {} } }];
    expect(headerPin({ menu: { items: signedOut } })).toBeUndefined();
  });
});
