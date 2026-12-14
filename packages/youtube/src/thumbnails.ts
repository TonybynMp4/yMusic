import { Thumbnail } from "@ymusic/core";

/**
 * Google serves cover art from URLs that encode the size in the path, like
 * `...=w120-h120-l90-rj`. Search only ever offers 120px, which looks soft the
 * moment it is used for anything larger than a list row, so the size is
 * rewritten to ask for what the UI actually wants. The original is kept as the
 * smallest entry, because a rewritten URL is a guess about somebody else's CDN
 * and the un-rewritten one is known to work.
 */
const SIZE_PATTERN = /=w\d+-h\d+/;
const PREFERRED_SIZE = 544;

export interface RawThumbnail {
  url?: unknown;
  width?: unknown;
  height?: unknown;
}

export function toThumbnails(raw: readonly RawThumbnail[] | undefined): Thumbnail[] {
  const parsed: Thumbnail[] = [];
  for (const candidate of raw ?? []) {
    const result = Thumbnail.safeParse(candidate);
    // A thumbnail is decoration. One malformed entry should cost that entry,
    // not the whole search result it was attached to.
    if (result.success) parsed.push(result.data);
  }
  if (parsed.length === 0) return [];

  // Largest first, whatever order YouTube sent them in (album headers come
  // smallest-first), so `[0]` is always the one to draw.
  parsed.sort((a, b) => b.width - a.width);
  const upgraded = upgrade(parsed[0]!);
  return upgraded ? [upgraded, ...parsed] : parsed;
}

function upgrade(thumbnail: Thumbnail): Thumbnail | null {
  if (thumbnail.width >= PREFERRED_SIZE) return null;
  if (!SIZE_PATTERN.test(thumbnail.url)) return null;
  return {
    url: thumbnail.url.replace(SIZE_PATTERN, `=w${PREFERRED_SIZE}-h${PREFERRED_SIZE}`),
    width: PREFERRED_SIZE,
    height: PREFERRED_SIZE,
  };
}

const AVATAR_SIZES = [544, 240, 120];

/**
 * A square, centre-cropped version of the same image. Google's CDN crops on
 * request (the `-p` flag), and an artist's banner and profile picture are one
 * image, so this is the avatar YouTube Music itself shows. Empty when the URL
 * is not in the resizable form.
 *
 * The banner's own options are replaced, not kept: some banners carry a `-dc…`
 * flag, and the CDN answers 400 to a URL that has it next to `-p`.
 */
export function squareCrop(thumbnails: readonly Thumbnail[]): Thumbnail[] {
  const source = thumbnails.find((t) => resizable(t.url) !== null);
  if (!source) return [];
  const base = resizable(source.url)!;
  return AVATAR_SIZES.map((size) => ({
    url: `${base}=w${size}-h${size}-p-l90-rj`,
    width: size,
    height: size,
  }));
}

/**
 * The URL before its size and options (`…=w1080-h450-l90-rj`), or null when
 * it does not end in them. Only the text after the last `=` is matched, by a
 * pattern anchored at both ends whose parts cannot overlap, so a long URL
 * costs one pass rather than backtracking.
 */
function resizable(url: string): string | null {
  const at = url.lastIndexOf("=");
  return at !== -1 && SIZE_AND_OPTIONS.test(url.slice(at)) ? url.slice(0, at) : null;
}

const SIZE_AND_OPTIONS = /^=w\d+-h\d+(?:-[\w-]*)?$/;
