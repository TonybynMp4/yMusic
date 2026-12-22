import { useEffect } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { videoIdFromTrackId, type Track } from "@ymusic/core";

import { engine } from "./engine.ts";

/** The song to look up for `track`: a YouTube one that came without a cover. */
function lacksDetails(track: Track | null) {
  return track !== null && track.thumbnails.length === 0 ? videoIdFromTrackId(track.id) : null;
}

/**
 * Looks up the album, cover and length of the current song when it came
 * without them, as one imported from Takeout does when Recap plays it. The
 * queue then has them to show, and the listening history saves them with the
 * play. YouTube is asked without the account.
 */
export function useTrackDetails(track: Track | null, onDetails: (track: Track) => void): void {
  const videoId = lacksDetails(track);
  const { data } = useQuery({
    queryKey: ["track-details", videoId],
    queryFn: videoId === null ? skipToken : () => engine.trackInfo(videoId, { signedOut: true }),
  });
  useEffect(() => {
    // Without a cover it would still lack one, and be put in again for ever.
    if (videoId !== null && data && data.thumbnails.length > 0) onDetails(data);
  }, [videoId, data, onDetails]);
}
