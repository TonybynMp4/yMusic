import { useQuery } from "@tanstack/react-query";
import type { BrowseCard } from "@ymusic/core";

import { engine } from "./engine.ts";
import { SUPERMIX } from "./libraryPlaylists.ts";
import { queryClient } from "./query.ts";

/**
 * The signed-in account's Supermix, named and drawn by YouTube, or null when
 * signed out, while it loads, and for an account YouTube has made none for.
 */
export function useSupermix(accountKey: string | null): BrowseCard | null {
  const mix = useQuery({
    queryKey: ["supermix", accountKey],
    queryFn: async (): Promise<BrowseCard | null> => {
      try {
        const cover = await engine.radioCover(SUPERMIX);
        return cover && { kind: "playlist", id: SUPERMIX, ...cover };
      } catch (error) {
        console.warn("Could not load My Supermix", error);
        throw error;
      }
    },
    enabled: accountKey !== null,
  });
  return accountKey === null ? null : (mix.data ?? null);
}

/** Asks for the mix again, after a Refresh of the library. */
export function reloadSupermix(): void {
  void queryClient.invalidateQueries({ queryKey: ["supermix"] });
}
