import { useState, type ReactNode } from "react";
import type { Track } from "@ymusic/core";

import { Button } from "@/components/ui/button";
import { ShelfHeader, type BrowseActions } from "./Browse.tsx";
import { isEmpty, SearchChips, YouTubeResults } from "./Search.tsx";
import { TrackList } from "./TrackList.tsx";
import type { YouTubeSearchState } from "./useYouTubeSearch.ts";

/** Local matches shown above YouTube's before "Show all". */
const LOCAL_PREVIEW = 5;

/**
 * One search over both sources: matching local files first, since they are
 * already yours, then YouTube Music.
 */
export function SearchPage(props: {
  query: string;
  local: readonly Track[];
  youtube: YouTubeSearchState;
  actions: BrowseActions;
  /** What the page shows before anything is typed, when there are recent searches. */
  recent: ReactNode;
}) {
  const { query, local, youtube, actions } = props;
  const [showAll, setShowAll] = useState(false);
  if (query.trim().length === 0) {
    return props.recent ? (
      <section className="mb-6">
        <ShelfHeader title="Recent searches" />
        {props.recent}
      </section>
    ) : (
      <Empty
        title="Search"
        detail="Find songs, videos, albums, playlists and artists on YouTube Music, and songs in your files."
      />
    );
  }
  const shown = showAll ? local : local.slice(0, LOCAL_PREVIEW);
  // Local files belong with everything, not with one kind of YouTube result.
  const withLocal = youtube.filter === null && local.length > 0;
  const nothing = !withLocal && isEmpty(youtube.results);
  return (
    <>
      <SearchChips youtube={youtube} />
      {withLocal && (
        <section className="mb-6">
          <ShelfHeader
            title="In your files"
            action={
              local.length > LOCAL_PREVIEW && (
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => setShowAll((all) => !all)}
                >
                  {showAll ? "Show fewer" : `Show all ${local.length}`}
                </Button>
              )
            }
          />
          <TrackList
            tracks={shown}
            currentId={actions.currentId}
            playing={actions.playing}
            onToggle={actions.onToggle}
            onPlay={(id) => actions.onPlay([...local], id)}
          />
        </section>
      )}
      {youtube.error ? (
        <Empty title="YouTube Music search unavailable" detail={youtube.error} />
      ) : nothing && !youtube.loading ? (
        <Empty title="No matches" detail={`Nothing matches “${query}”.`} />
      ) : (
        <YouTubeResults youtube={youtube} actions={actions} />
      )}
    </>
  );
}

function Empty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-8 py-24 text-center">
      <p className="text-sm">{title}</p>
      <p className="text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}
