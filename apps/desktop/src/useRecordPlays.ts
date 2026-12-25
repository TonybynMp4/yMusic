import { useEffect, useRef } from "react";
import type { TrackId } from "@ymusic/core";

import { recordPlayed } from "./recent.ts";
import { tracksIn, type LocalLibrary } from "./useLocalLibrary.ts";
import type { usePlayer } from "./usePlayer.ts";

/**
 * Notes the local folders of each local file that starts playing, for the
 * library's "Recently played" sort of local files. YouTube orders the
 * account's lists itself.
 */
export function useRecordPlays(player: ReturnType<typeof usePlayer>, library: LocalLibrary) {
  const playing = player.playback.status === "playing";
  const track = player.track;
  const recorded = useRef<TrackId | null>(null);
  const { all, folders } = library;
  useEffect(() => {
    if (!playing || track === null || recorded.current === track.id) return;
    recorded.current = track.id;
    const local = all.find((t) => t.id === track.id);
    if (!local) return;
    recordPlayed([
      "local:",
      ...folders.filter((folder) => tracksIn([local], folder).length > 0).map((f) => `local:${f}`),
    ]);
  }, [playing, track, all, folders]);
}
