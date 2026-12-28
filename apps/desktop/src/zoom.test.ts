// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { defaultSettings } from "@ymusic/ipc";
import { describe, expect, it, vi } from "vitest";

import type { SettingsState } from "./useSettings.ts";
import { useZoomKeys, zoomForKey, zoomOptions, zoomStep } from "./zoom.ts";

vi.mock("@ymusic/ipc", async (original) => ({
  ...(await original<typeof import("@ymusic/ipc")>()),
  isTauri: true,
}));

const ctrl = (key: string, code = "") => ({
  ctrlKey: true,
  altKey: false,
  metaKey: false,
  key,
  code,
});

describe("zoomStep", () => {
  it("moves to the next level and stops at the ends", () => {
    expect(zoomStep(100, 1)).toBe(110);
    expect(zoomStep(100, -1)).toBe(90);
    expect(zoomStep(200, 1)).toBe(200);
    expect(zoomStep(50, -1)).toBe(50);
  });

  it("moves from a level between the steps to the nearest one that way", () => {
    expect(zoomStep(120, 1)).toBe(125);
    expect(zoomStep(120, -1)).toBe(110);
  });
});

describe("zoomForKey", () => {
  it("takes + with and without Shift, - and 0", () => {
    expect(zoomForKey(ctrl("+"), 100)).toBe(110);
    expect(zoomForKey(ctrl("="), 100)).toBe(110);
    expect(zoomForKey(ctrl("-"), 100)).toBe(90);
    expect(zoomForKey(ctrl("0"), 150)).toBe(100);
  });

  it("resets from the 0 key of an AZERTY keyboard", () => {
    expect(zoomForKey(ctrl("à", "Digit0"), 150)).toBe(100);
  });

  it("leaves other presses alone", () => {
    expect(zoomForKey({ ...ctrl("+"), ctrlKey: false }, 100)).toBeNull();
    expect(zoomForKey({ ...ctrl("0"), altKey: true }, 150)).toBeNull();
    expect(zoomForKey(ctrl("a"), 100)).toBeNull();
  });
});

it("lists a saved level that is not one of the steps, in order", () => {
  const values = zoomOptions(120).map((option) => option.value);
  expect(values.slice(6, 9)).toEqual(["110", "120", "125"]);
  expect(zoomOptions(100)).toHaveLength(11);
});

it("leaves a press something else has handled, as the cover cropper does", () => {
  const update = vi.fn<SettingsState["update"]>();
  const { unmount } = renderHook(() => useZoomKeys({ settings: defaultSettings, update }));
  const press = () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true }),
    );

  press();
  expect(update).toHaveBeenCalledExactlyOnceWith({ zoom: 110 });

  const cropper = (event: Event) => event.preventDefault();
  document.body.addEventListener("keydown", cropper);
  press();
  document.body.removeEventListener("keydown", cropper);
  expect(update).toHaveBeenCalledOnce();
  unmount();
});
