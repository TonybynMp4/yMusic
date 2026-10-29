import { useQuery } from "@tanstack/react-query";
import { PLAY_HISTORY_WINDOW_MS, type PlayHistory } from "@ymusic/core";
import { historyLastPlayed } from "@ymusic/ipc";

const none: PlayHistory = {};

/**
 * When each song last counted as a listen on this device in the last 60
 * days, for fewer repeats: older plays weigh the same as never played.
 * Keyed under `recap`, so recording a listen or clearing the history, which
 * invalidate that, refresh it. Empty until the first answer arrives.
 */
export function useLastPlayed(): PlayHistory {
  const { data } = useQuery({
    queryKey: ["recap", "lastPlayed"],
    queryFn: () => historyLastPlayed(Date.now() - PLAY_HISTORY_WINDOW_MS),
  });
  return data ?? none;
}
