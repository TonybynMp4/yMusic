import { useEffect, useRef } from "react";

import { Spinner } from "@/components/ui/spinner";

/**
 * The end of a list that has more to fetch. Coming within a screen of it loads
 * the next page, as YouTube Music does; there is no button.
 */
export function LoadMore(props: { loading: boolean; label: string; onReach: () => void }) {
  const { loading, label, onReach } = props;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = end.current;
    if (!target || loading) return;
    // The margin only widens the root, so the root has to be the scroll area
    // the list sits in, not the window.
    const root = target.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) onReach();
      },
      { root, rootMargin: "100% 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [loading, onReach]);
  return (
    <div ref={end} className="flex h-12 items-center justify-center text-xs text-muted-foreground">
      {loading && (
        <span className="flex items-center gap-2">
          <Spinner size={14} />
          {label}
        </span>
      )}
    </div>
  );
}
