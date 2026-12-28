import { useCallback, useRef, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";

import { IconButton } from "@/components/IconButton";

export interface Carousel {
  /** Goes on the element that scrolls. */
  ref: (row: HTMLElement | null) => (() => void) | undefined;
  /** Whether there is more to the left, and to the right. */
  before: boolean;
  after: boolean;
  /** Scrolls to the items past one edge. */
  page: (direction: -1 | 1) => void;
}

/**
 * A row that scrolls sideways with arrows in its heading and no scrollbar, as
 * YouTube Music's shelves do. Give the row `ref` and `no-scrollbar`, and the
 * result to `CarouselArrows`.
 */
export function useCarousel(): Carousel {
  const element = useRef<HTMLElement | null>(null);
  const [before, setBefore] = useState(false);
  const [after, setAfter] = useState(false);

  const ref = useCallback((row: HTMLElement | null) => {
    element.current = row;
    if (row === null) return undefined;
    // A pixel of slack: scroll positions are fractional on a scaled display.
    const measure = () => {
      setBefore(row.scrollLeft > 1);
      setAfter(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    measure();
    row.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    resized.observe(row);
    const changed = new MutationObserver(measure);
    changed.observe(row, { childList: true });
    return () => {
      element.current = null;
      row.removeEventListener("scroll", measure);
      resized.disconnect();
      changed.disconnect();
    };
  }, []);

  const page = useCallback((direction: -1 | 1) => {
    if (element.current) scrollPage(element.current, direction);
  }, []);

  return { ref, before, after, page };
}

/** Moves by whole items, so the first one showing is never cut off. */
function scrollPage(row: HTMLElement, direction: -1 | 1): void {
  const { left, right, width } = row.getBoundingClientRect();
  const start = left + parseFloat(getComputedStyle(row).paddingLeft);
  const items = [...row.children].map((item) => item.getBoundingClientRect());
  const first =
    direction === 1
      ? items.find((item) => item.right > right + 1)
      : items.find((item) => item.left >= start - width);
  if (first === undefined) return;
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollBy({ left: first.left - start, behavior: smooth ? "smooth" : "auto" });
}

/** Nothing when the whole row fits. */
export function CarouselArrows({ carousel }: { carousel: Carousel }) {
  const { before, after, page } = carousel;
  if (!before && !after) return null;
  return (
    <div className="flex shrink-0 gap-1">
      <IconButton label="Previous" disabled={!before} onClick={() => page(-1)}>
        <IconChevronLeft />
      </IconButton>
      <IconButton label="Next" disabled={!after} onClick={() => page(1)}>
        <IconChevronRight />
      </IconButton>
    </div>
  );
}
