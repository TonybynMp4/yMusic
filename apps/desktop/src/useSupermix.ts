import { useQuery } from "@tanstack/react-query";
import type { BrowseCard } from "@ymusic/core";

import { engine } from "./engine.ts";
import { queryClient } from "./query.ts";

/**
 * My Supermix, YouTube Music's endless mix of everything the account plays.
 * The id is taken to be the same for every account, with the session deciding
 * whose mix it is. See `docs/radio.md`.
 */
export const SUPERMIX = "RDTMAK5uy_kset8DisdE7LSD4TNjEVvrKRTmG7a56sY";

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
