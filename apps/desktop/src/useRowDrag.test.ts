// @vitest-environment jsdom
import { type PointerEvent as ReactPointerEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { type Drag, useRowDrag } from "./useRowDrag.ts";

const ROW = 48;

afterEach(cleanup);

/** Picks up the fifth of five rows and holds it over the second. */
function dragging() {
  const onMove = vi.fn<(from: number, to: number) => void>();
  const scroller = document.createElement("div");
  const seen: (Drag | null)[] = [];
  const hook = renderHook(
    ({ list }: { list: unknown }) => {
      const value = useRowDrag(scroller, ROW, 5, onMove, list);
      seen.push(value.drag);
      return value;
    },
    { initialProps: { list: "old" } as { list: unknown } },
  );
  const press = { button: 0, clientY: 4 * ROW, preventDefault: () => {} };
  act(() => hook.result.current.startDrag(4, press as ReactPointerEvent));
  act(() => void window.dispatchEvent(new MouseEvent("pointermove", { clientY: ROW })));
  return { ...hook, onMove, seen };
}

const release = () => act(() => void window.dispatchEvent(new MouseEvent("pointerup")));

describe("useRowDrag", () => {
  it("moves the row on release", () => {
    const { result, rerender, onMove } = dragging();
    rerender({ list: "old" });
    expect(result.current.drag).toMatchObject({ from: 4, to: 1 });
    release();
    expect(onMove).toHaveBeenCalledExactlyOnceWith(4, 1);
    expect(result.current.drag).toBeNull();
  });

  it("drops the drag when other rows arrive, from the first render with them", () => {
    const { rerender, onMove, seen } = dragging();
    seen.length = 0;
    rerender({ list: "new" });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((drag) => drag === null)).toBe(true);
    release();
    expect(onMove).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe("");
  });
});
