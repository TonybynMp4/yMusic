import { createContext, useContext } from "react";
import type { PlaylistPage, VideoId } from "@ymusic/core";

import type { Interactions } from "./Interactions.tsx";
import type { RadioSeed } from "./radioSeeds.ts";

/** What the menus get: the app's interactions, and the dialogs `InteractionsProvider` holds. */
export interface Context extends Interactions {
  /** Opens the "New playlist" dialog; the playlist starts with these songs. */
  createPlaylist: (videoIds: () => Promise<VideoId[]>) => void;
  /** Opens the edit dialog for one of your playlists. */
  editPlaylist: (page: PlaylistPage) => void;
  /** Asks before deleting one of your playlists. */
  deletePlaylist: (page: PlaylistPage) => void;
  /** Opens the system's share sheet for a link, or the app's own where there is none. */
  share: (url: string) => void;
  /** Opens the radio builder with these seeds picked. */
  createRadio: (seeds: RadioSeed[]) => void;
}

export const InteractionsContext = createContext<Context | null>(null);

export function useInteractions(): Context {
  const value = useContext(InteractionsContext);
  if (value === null) throw new Error("interactions used outside InteractionsProvider");
  return value;
}
