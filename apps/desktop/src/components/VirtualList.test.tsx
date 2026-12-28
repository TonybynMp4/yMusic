// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { VirtualList } from "./VirtualList.tsx";

/** A list opened part way down, as the queue opens on the playing song. */
function OpenedAt({ top }: { top: number }) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    scroller?.scrollTo({ top });
  }, [scroller, top]);
  return (
    <div ref={setScroller} data-testid="scroller">
      {scroller && (
        <VirtualList
          count={500}
          scroller={scroller}
          rowHeight={48}
          getKey={String}
          renderRow={String}
        />
      )}
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom lays nothing out, so it has no scrollTo.
  Element.prototype.scrollTo = function (this: Element, to?: ScrollToOptions | number) {
    if (typeof to === "object") this.scrollTop = to.top ?? this.scrollTop;
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollTo");
});

it.each([
  ["", false],
  [" in StrictMode, which mounts the list twice", true],
])("leaves the scroll where the list was opened%s", (_, strict) => {
  const list = <OpenedAt top={4800} />;
  const { getByTestId } = render(strict ? <StrictMode>{list}</StrictMode> : list);
  expect(getByTestId("scroller").scrollTop).toBe(4800);
});
