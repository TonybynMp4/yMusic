import type { LocalTrack } from "@ymusic/ipc";

/**
 * The local files whose artist or album artist is `name`, ignoring case and
 * accents, in album order. A tag naming several artists ("A, B", "A feat. B",
 * "A & B", "A/B") counts for each of them as well as for the whole. The cost
 * is a group whose name has one of those in it: "Earth, Wind & Fire" also
 * shows on a page named "Fire", and "AC/DC" on one named "AC". Collaborations
 * tagged that way are far more common than a page for one of those parts.
 */
export function localByArtist(local: readonly LocalTrack[], name: string): LocalTrack[] {
  const wanted = normalize(name);
  if (wanted === "") return [];
  const credits = (tag: string | null | undefined) =>
    tag != null && (normalize(tag) === wanted || splitArtists(tag).includes(wanted));
  return local
    .filter((track) => track.artists.some((a) => credits(a.name)) || credits(track.albumArtist))
    .toSorted(
      (a, b) =>
        // Songs with no album after the albums; two albums of one name kept
        // apart by their album artist.
        Number(a.album === null) - Number(b.album === null) ||
        collator.compare(a.album ?? "", b.album ?? "") ||
        collator.compare(a.albumArtist ?? "", b.albumArtist ?? "") ||
        (a.discNumber ?? 0) - (b.discNumber ?? 0) ||
        (a.trackNumber ?? 0) - (b.trackNumber ?? 0) ||
        collator.compare(a.title, b.title),
    );
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function normalize(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The names in a tag that credits several artists, normalized. */
function splitArtists(tag: string): string[] {
  return (
    normalize(tag)
      // "feat", "feat.", "featuring", "ft" and "ft." only as whole words, so
      // "Feather" stays whole. Not `\b`, which takes a letter such as "ø" for
      // a word's edge, so "søft" would split. Brackets go too: "A (feat. B)".
      .split(/\s*(?:[,;/&()[\]]|(?<![\p{L}\p{N}])(?:feat(?:uring)?|ft)(?:\.|(?=\s)))\s*/u)
      .filter(Boolean)
  );
}
