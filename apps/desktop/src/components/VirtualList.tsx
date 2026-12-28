import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

interface Props {
  count: number;
  /** The element that scrolls. The list may sit anywhere inside it, below a header say. */
  scroller: HTMLElement;
  rowHeight: number;
  getKey: (index: number) => string;
  renderRow: (index: number) => ReactNode;
  /** Rows kept mounted past each edge of the viewport, so a quick scroll lands on rows already drawn. */
  overscan?: number;
  className?: string;
}

/**
 * Renders only the rows near the viewport, so a liked-songs list of thousands
 * costs what a screenful does. Rows are one fixed height, which is what lets
 * the list skip measuring them.
 */
export function VirtualList({
  count,
  scroller,
  rowHeight,
  getKey,
  renderRow,
  overscan = 8,
  className,
}: Props) {
  const list = useRef<HTMLUListElement>(null);
  // Where the list starts inside the scrolled content. It moves when anything
  // above it changes height, such as a description being expanded.
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () =>
      setOffset(
        element.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller.firstElementChild ?? scroller);
    return () => observer.disconnect();
  }, [scroller]);

  // oxlint-disable-next-line react/incompatible-library -- the React Compiler does not run on this app, so nothing caches it
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    overscan,
    scrollMargin: offset,
    getItemKey: getKey,
    // It only reads the scroll. Left to itself it writes the offset it knows
    // when it mounts, and StrictMode's second mount put a queue just opened on
    // the playing song back at its first. Fixed rows need no other correction.
    scrollToFn: () => {},
    // Rows come in a render React schedules, not one forced inside the scroll
    // event: the overscan keeps them ahead of the viewport, and the scroll
    // itself never waits on React.
    useFlushSync: false,
  });

  return (
    <ul
      ref={list}
      className={className}
      // Contained, so mounting rows lays out only the list.
      style={{ position: "relative", height: virtualizer.getTotalSize(), contain: "layout style" }}
    >
      {virtualizer.getVirtualItems().map((item) => (
        <li
          key={item.key}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: item.size,
            // A row's size never depends on what is inside it. Not `strict`:
            // paint containment would clip a dragged queue row's shadow.
            contain: "size layout style",
            transform: `translateY(${item.start - offset}px)`,
          }}
        >
          {renderRow(item.index)}
        </li>
      ))}
    </ul>
  );
}
