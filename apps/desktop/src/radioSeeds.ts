import {
  videoIdFromTrackId,
  type BrowseCard,
  type SearchResults,
  type Thumbnail,
  type Track,
  type VideoId,
} from "@ymusic/core";

/**
 * What a radio grows from: an artist or a song. An artist picked here is
 * known by its channel, and its Knowledge Graph id (`radioArtist`) is looked
 * up; one read back from a radio being edited is known by that id alone.
 */
export type RadioSeed =
  | {
      kind: "artist";
      channelId: string | null;
      radioArtist?: string;
      name: string;
      thumbnails: Thumbnail[];
    }
  | { kind: "song"; videoId: VideoId; title: string; thumbnails: Thumbnail[] };

export function unnamedArtist(radioArtist: string): Extract<RadioSeed, { kind: "artist" }> {
  return { kind: "artist", channelId: null, radioArtist, name: "Unknown artist", thumbnails: [] };
}

export function unnamedSong(videoId: VideoId): RadioSeed {
  return { kind: "song", videoId, title: "Unknown song", thumbnails: [] };
}

export function seedKey(seed: RadioSeed): string {
  if (seed.kind === "song") return `song:${seed.videoId}`;
  return seed.channelId !== null ? `artist:${seed.channelId}` : `artist-kg:${seed.radioArtist}`;
}

export function artistSeed(card: BrowseCard): RadioSeed {
  return { kind: "artist", channelId: card.id, name: card.title, thumbnails: card.thumbnails };
}

export function songSeed(track: Track): RadioSeed | null {
  const videoId = videoIdFromTrackId(track.id);
  return videoId
    ? { kind: "song", videoId, title: track.title, thumbnails: track.thumbnails }
    : null;
}

/** The artists and songs a search offers as seeds, the top result first, artists first. */
export function seedsFrom(results: SearchResults): RadioSeed[] {
  const artists: BrowseCard[] = [];
  const songs: Track[] = [];
  const top = results.top?.item;
  if (top?.kind === "card" && top.card.kind === "artist") artists.push(top.card);
  if (top?.kind === "track") songs.push(top.track);
  for (const shelf of results.shelves) {
    if (shelf.kind === "cards") artists.push(...shelf.cards.filter((c) => c.kind === "artist"));
    else if (shelf.filter === "songs") songs.push(...shelf.tracks);
  }
  const seeds = new Map<string, RadioSeed>();
  for (const card of artists) seeds.set(`artist:${card.id}`, artistSeed(card));
  for (const track of songs) {
    const seed = songSeed(track);
    if (seed) seeds.set(seedKey(seed), seed);
  }
  return [...seeds.values()];
}

/**
 * The keys of artists already in the list under another key: one read back
 * from a radio is known by its Knowledge Graph id, and the same one picked in
 * the search by its channel. `radioArtists` holds each one's Knowledge Graph
 * id, empty while it is looked up or when it has none. The first is kept.
 */
export function repeatedArtists(
  artists: readonly RadioSeed[],
  radioArtists: readonly (string | null | undefined)[],
): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  artists.forEach((seed, i) => {
    const id = radioArtists[i];
    if (!id) return;
    if (seen.has(id)) repeated.add(seedKey(seed));
    seen.add(id);
  });
  return repeated;
}
