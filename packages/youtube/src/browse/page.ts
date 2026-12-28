import { type Artist, BrowseCard, type CardShelf, type Pin, type Thumbnail } from "@ymusic/core";

import { toArtists } from "../parse.ts";
import { pinOf, type RawMenu } from "../pins.ts";
import { toThumbnails, type RawThumbnail } from "../thumbnails.ts";

/**
 * What album, artist, playlist and library pages from YouTube Music share.
 *
 * Same stance as `parse.ts`: youtubei.js's objects are read structurally,
 * through the few fields used here, and a row that does not fit is dropped
 * rather than failing the page.
 */

/** Anything youtubei.js renders as text: a `Text` with runs, or a plain string. */
export interface RawText {
  toString(): string;
  runs?: readonly { text?: unknown; endpoint?: RawEndpoint | null }[] | null;
}

export interface RawEndpoint {
  name?: unknown;
  payload?: {
    browseId?: unknown;
    playlistId?: unknown;
    videoId?: unknown;
    params?: unknown;
  } | null;
}

/** A header button: the library toggle, the play button, "Shuffle", "Mix". */
export interface RawButton {
  type?: unknown;
  is_toggled?: unknown;
  endpoint?: RawEndpoint | null;
  /** On the header's dots, which are a `Menu` among the buttons. */
  items?: readonly unknown[] | null;
}

export interface RawHeader {
  title?: RawText | null;
  subtitle?: RawText | null;
  second_subtitle?: RawText | null;
  strapline_text_one?: RawText | null;
  /** Text on an artist's header; a shelf holding the text on a playlist's. */
  description?: RawText | { description?: RawText | null } | null;
  thumbnail?: { contents?: readonly RawThumbnail[] | null } | null;
  thumbnails?: readonly RawThumbnail[] | null;
  /** The round picture on a `MusicVisualHeader`, when YouTube sends one. */
  foreground_thumbnail?: { contents?: readonly RawThumbnail[] | null } | null;
  buttons?: readonly RawButton[] | null;
  /** An artist's. */
  subscription_button?: { subscribed?: unknown } | null;
  start_radio_button?: RawButton | null;
  /** An artist's dots. An album's and a playlist's are among the buttons. */
  menu?: RawMenu | null;
}

interface RawCard {
  id?: unknown;
  item_type?: unknown;
  title?: RawText | string | null;
  /** A list row's artist has a name rather than a title. */
  name?: string | null;
  subtitle?: RawText | null;
  /** An array on a card, a `MusicThumbnail` on a list row. */
  thumbnail?: readonly RawThumbnail[] | { contents?: readonly RawThumbnail[] | null } | null;
  endpoint?: RawEndpoint | null;
  menu?: RawMenu | null;
}

export interface RawSection {
  type?: unknown;
  title?: RawText | null;
  header?: {
    title?: RawText | null;
    /** The "More" button at the shelf's end. */
    more_content?: { endpoint?: RawEndpoint | null } | null;
  } | null;
  contents?: readonly unknown[] | null;
  endpoint?: RawEndpoint | null;
}

/** Playlists are opened by their bare id; browse ids for them carry a `VL` prefix. */
export function playlistIdFromBrowseId(id: string): string {
  return id.startsWith("VL") ? id.slice(2) : id;
}

/** A row of cards, or null for a section that is not one or holds nothing we can open. */
export function shelfOf(section: RawSection): CardShelf | null {
  if (section.type !== "MusicCarouselShelf") return null;
  const title = text(section.title) ?? text(section.header?.title) ?? "";
  const cards = (section.contents ?? [])
    .map((card) => toCard(card as RawCard))
    .filter((card): card is BrowseCard => card !== null);
  // A shelf of videos has no card kind we can open; it drops out here.
  if (cards.length === 0) return null;
  return { title, cards, more: discographyOf(section.header?.more_content?.endpoint) };
}

/** Where a shelf's "More" leads, when that is the artist's discography. */
function discographyOf(endpoint: RawEndpoint | null | undefined): CardShelf["more"] {
  const id = browseId(endpoint);
  if (!id?.startsWith(DISCOGRAPHY_PREFIX)) return null;
  const params = endpoint?.payload?.params;
  return { browseId: id, params: typeof params === "string" && params ? params : null };
}

/** An artist's discography page is their channel id behind this prefix. */
const DISCOGRAPHY_PREFIX = "MPAD";

const CARD_KINDS: Record<string, BrowseCard["kind"]> = {
  album: "album",
  playlist: "playlist",
  artist: "artist",
  library_artist: "artist",
};

/** A library artist's browse id is the channel id behind this prefix. */
export const LIBRARY_ARTIST_PREFIX = "MPLA";

/** The rows of a library list that open as `kind`; anything else drops out. */
export function cardsOf(items: readonly unknown[], kind: BrowseCard["kind"]): BrowseCard[] {
  return items
    .map((item) => toCard(item as RawCard))
    .filter((card): card is BrowseCard => card?.kind === kind);
}

export function toCard(raw: RawCard): BrowseCard | null {
  const kind = typeof raw.item_type === "string" ? CARD_KINDS[raw.item_type] : undefined;
  const id = browseId(raw.endpoint) ?? (typeof raw.id === "string" ? raw.id : null);
  const title =
    typeof raw.title === "string" ? raw.title : (text(raw.title) ?? text(raw.name ?? null));
  if (!kind || !id || !title) return null;
  const card = BrowseCard.safeParse({
    kind,
    id: cardId(kind, id),
    title,
    subtitle: text(raw.subtitle),
    thumbnails: toThumbnails(cardThumbnails(raw.thumbnail)),
    pin: pinOf(raw.menu),
  });
  return card.success ? card.data : null;
}

function cardThumbnails(raw: RawCard["thumbnail"]): readonly RawThumbnail[] | undefined {
  if (raw === null || raw === undefined) return undefined;
  if ("contents" in raw) return raw.contents ?? undefined;
  return raw as readonly RawThumbnail[];
}

function cardId(kind: BrowseCard["kind"], id: string): string {
  if (kind === "playlist") return playlistIdFromBrowseId(id);
  if (kind === "artist" && id.startsWith(`${LIBRARY_ARTIST_PREFIX}UC`)) {
    return id.slice(LIBRARY_ARTIST_PREFIX.length);
  }
  return id;
}

export function text(raw: RawText | string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.toString().trim();
  // youtubei.js renders an absent `Text` as the literal "N/A".
  return value.length > 0 && value !== "N/A" ? value : null;
}

export function browseId(endpoint: RawEndpoint | null | undefined): string | null {
  const id = endpoint?.payload?.browseId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** An album's byline: each run that links to a channel is an artist. */
export function artistsFromRuns(raw: RawText | null | undefined): Artist[] {
  const runs = raw?.runs ?? [];
  const linked = runs
    .map((run) => ({ name: run.text, channel_id: browseId(run.endpoint) }))
    .filter((run) => run.channel_id?.startsWith("UC"));
  if (linked.length > 0) return toArtists(linked);
  const name = text(raw);
  return name ? [{ name, channelId: null }] : [];
}

/**
 * Whether the library toggle, a bookmark on albums and playlists, is on. A
 * playlist can have a shuffle toggle before it, so its `likeEndpoint` tells it
 * apart. Null on your own playlists, which have none, and signed out, where it
 * opens a sign-in prompt and youtubei.js leaves its `endpoint` empty.
 */
export function savedIn(header: RawHeader): boolean | null {
  const toggle = header.buttons?.find(
    (b) => b.type === "ToggleButton" && b.endpoint?.name === "likeEndpoint",
  );
  return typeof toggle?.is_toggled === "boolean" ? toggle.is_toggled : null;
}

/** The pin toggle in a page's own menu. */
export function headerPin(header: RawHeader): Pin | undefined {
  return pinOf(header.menu ?? header.buttons?.find((b) => b.type === "Menu"));
}

export function playlistOf(raw: RawButton | null | undefined): string | null {
  const id = raw?.endpoint?.payload?.playlistId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function descriptionOf(header: RawHeader): string | null {
  const raw = header.description;
  if (raw && "description" in raw) return text(raw.description);
  return text(raw as RawText | null | undefined);
}

export function headerThumbnails(header: RawHeader): Thumbnail[] {
  return toThumbnails(header.thumbnail?.contents ?? header.thumbnails ?? undefined);
}
