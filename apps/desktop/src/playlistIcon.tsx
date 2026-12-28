import { IconDisc, IconHeart, IconPlaylist, IconSparkles, IconUser } from "@tabler/icons-react";
import { createContext, useContext } from "react";
import type { BrowseCard, Thumbnail } from "@ymusic/core";

import { LIKED_MUSIC, SUPERMIX } from "./libraryPlaylists.ts";

/** Playlists YouTube fills itself, with an icon of their own in {@link PlaylistIcon}. */
const AUTO_PLAYLISTS: readonly string[] = [LIKED_MUSIC, SUPERMIX];

/** Whether those playlists show their icon in place of YouTube's picture. */
export const AutoPlaylistIconsContext = createContext(false);

/**
 * The pictures to draw for the item with this id: none for a playlist with its
 * own icon when the setting asks for it, so whatever draws it falls back to
 * {@link PlaylistIcon}.
 */
export function usePictures(id: string, thumbnails: readonly Thumbnail[]): readonly Thumbnail[] {
  const icons = useContext(AutoPlaylistIconsContext);
  return icons && AUTO_PLAYLISTS.includes(id) ? NONE : thumbnails;
}

/** One array, so `Art` doesn't see a new list on every render. */
const NONE: readonly Thumbnail[] = [];

/** Drawn when a playlist has no picture. */
export function PlaylistIcon({ id, size, stroke }: { id: string; size: number; stroke: number }) {
  if (id === LIKED_MUSIC) return <IconHeart size={size} stroke={stroke} />;
  if (id === SUPERMIX) return <IconSparkles size={size} stroke={stroke} />;
  return <IconPlaylist size={size} stroke={stroke} />;
}

/** Drawn when an artist, album or playlist has no picture. */
export function CardIcon({ card, ...icon }: { card: BrowseCard; size: number; stroke: number }) {
  if (card.kind === "artist") return <IconUser {...icon} />;
  if (card.kind === "album") return <IconDisc {...icon} />;
  return <PlaylistIcon id={card.id} {...icon} />;
}
