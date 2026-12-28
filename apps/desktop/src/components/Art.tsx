import { useMemo, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Thumbnail } from "@ymusic/core";
import { isTauri } from "@ymusic/ipc";

import { cn } from "@/lib/utils";

/**
 * In the app, remote artwork loads through the Rust `img` scheme
 * (`src-tauri/src/images.rs`), which retries and caches it on disk: loaded
 * straight from Google's CDN, a share of images fails in the webview. Local
 * artwork, and everything in a plain browser, loads as is.
 */
export function source(url: string): string {
  return isTauri && url.startsWith("https://") ? convertFileSrc(url, "img") : url;
}

interface Props {
  thumbnails: readonly Thumbnail[];
  /** The rendered width in CSS pixels, to pick the smallest size that stays sharp. */
  width: number;
  className?: string;
  style?: CSSProperties;
  /** Drawn when there is no artwork, or none of it would load. */
  fallback?: ReactNode;
  /** Load at once rather than when scrolled near. */
  lazy?: boolean;
}

export function Art({ thumbnails, width, className, style, fallback, lazy = true }: Props) {
  const density = useSyncExternalStore(onResize, screenDensity);
  const urls = useMemo(() => candidates(thumbnails, width * density), [thumbnails, width, density]);
  const key = urls.join(" ");
  // Which candidate is showing; past the end means all of them failed.
  const [failed, setFailed] = useState({ key, count: 0 });
  const index = failed.key === key ? failed.count : 0;

  if (index >= urls.length) {
    return (
      <span
        className={cn(
          "flex items-center justify-center bg-secondary text-muted-foreground",
          className,
        )}
        style={style}
      >
        {fallback}
      </span>
    );
  }
  return (
    <img
      key={index}
      src={source(urls[index]!)}
      alt=""
      loading={lazy ? "lazy" : "eager"}
      decoding="async"
      onError={() => setFailed({ key, count: index + 1 })}
      className={cn("bg-secondary object-cover", className)}
      style={style}
    />
  );
}

/**
 * Screen pixels per CSS pixel. The app's zoom counts too, in WebKitGTK as in
 * Chromium, and changing it resizes the page.
 */
const screenDensity = () => window.devicePixelRatio || 1;

function onResize(changed: () => void): () => void {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/**
 * The smallest size that covers `needed` screen pixels goes first, then the
 * rest largest to smallest, so a failure steps to another size.
 */
function candidates(thumbnails: readonly Thumbnail[], needed: number): string[] {
  const bySize = [...thumbnails].sort((a, b) => b.width - a.width);
  const fit = bySize.findLast((t) => t.width >= needed) ?? bySize[0];
  if (!fit) return [];
  const rest = bySize.filter((t) => t !== fit).map((t) => t.url);
  return [...new Set([fit.url, ...rest])];
}
