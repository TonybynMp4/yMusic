import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { IconArrowLeft } from "@tabler/icons-react";
import {
  isPlayable,
  type Track,
  type TrackId,
  type VideoId,
  videoIdFromTrackId,
} from "@ymusic/core";
import type { SavedVolume, Settings } from "@ymusic/ipc";
import type { Rating } from "@ymusic/youtube/host";

import { IconButton } from "@/components/IconButton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { showSnackbar } from "@/lib/snackbar";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./AccountMenu.tsx";
import { ArtistLibraryPage, BrowseView, DiscographyPage, type BrowseActions } from "./Browse.tsx";
import { errorMessage } from "./errors.ts";
import { FullPlayer } from "./FullPlayer.tsx";
import { InteractionsProvider, type Interactions } from "./Interactions.tsx";
import { LibraryView } from "./Library.tsx";
import { LocalView } from "./Local.tsx";
import { NowPlaying } from "./NowPlaying.tsx";
import { ScrollParent } from "./scroll.ts";
import { RecentSearches, SearchBar } from "./SearchBar.tsx";
import { SearchPage } from "./SearchPage.tsx";
import { SettingsView } from "./Settings.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { TitleBar } from "./TitleBar.tsx";
import { UpdateNotice } from "./UpdateNotice.tsx";
import { useAccount } from "./useAccount.ts";
import { forgetPage, viewKey, type View } from "./useBrowse.ts";
import { useLocalLibrary } from "./useLocalLibrary.ts";
import { useLibraryPlaylists } from "./useLibraryPlaylists.ts";
import { useMediaQuery } from "./useMediaQuery.ts";
import { forgetSaved } from "./useSavedLibrary.ts";
import { useMediaSession } from "./useMediaSession.ts";
import { usePlaybackFailures } from "./usePlaybackFailures.ts";
import { useRecordPlays } from "./useRecordPlays.ts";
import { useResume } from "./useResume.ts";
import { useSavedQueue } from "./useSavedQueue.ts";
import { searchHistoryIn, useSearchHistory } from "./useSearchHistory.ts";
import { useSettings } from "./useSettings.ts";
import { useUpdates } from "./useUpdates.ts";
import { usePlayer } from "./usePlayer.ts";
import type { PlayFrom } from "./useQueueSource.ts";
import { useViewHistory, useBackShortcuts } from "./useViewHistory.ts";
import { useYouTubeSearch } from "./useYouTubeSearch.ts";

// Loaded when first opened: only Recap uses the chart library, about a
// quarter of the app's script if it came along at startup.
const RecapView = lazy(() => import("./Recap.tsx").then((m) => ({ default: m.RecapView })));

const SIDEBAR_KEY = "ymusic.sidebar-collapsed";

export function App(props: { settings: Settings; volume: SavedVolume }) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const pages = useViewHistory();
  const { view, depth, viewport } = pages;
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(SIDEBAR_KEY) === "1");
  // Below 640 px the sidebar starts collapsed whatever was saved, as YouTube
  // Music's guide does. Expanded there, it floats over the page.
  const narrow = useMediaQuery("(max-width: 639px)");
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  if (!narrow && narrowExpanded) setNarrowExpanded(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);

  const library = useLocalLibrary(query);
  const settings = useSettings(props.settings);
  const account = useAccount();
  const signedIn = account.account !== null;
  // Only "youtube" searches with the account: that is what records them there.
  const youtube = useYouTubeSearch(
    query,
    true,
    searchHistoryIn(settings.settings.searchHistory, signedIn) === "youtube",
  );
  const searchEmpty = query.trim().length === 0;
  // The empty search page lists recent searches itself; over any other page
  // they drop down from the focused box.
  const recentOnPage = searchEmpty && view === null;
  const recentInBox = searchEmpty && searchFocused && view !== null;
  const searchHistory = useSearchHistory(
    settings.settings.searchHistory,
    signedIn,
    recentOnPage || recentInBox,
  );
  const player = usePlayer(settings, account.account?.name ?? null, props.volume.volume);
  const playlists = useLibraryPlaylists(account.account?.name ?? null);
  useMediaSession(player);
  useRecordPlays(player, library);
  const resumed = useResume(player, account.account?.name ?? null, !account.busy);
  useSavedQueue(player, resumed);
  usePlaybackFailures(player);
  const updates = useUpdates(props.settings.checkForUpdates);

  const toggleSidebar = () => {
    if (narrow) return setNarrowExpanded((e) => !e);
    setCollapsed((c) => {
      localStorage.setItem(SIDEBAR_KEY, c ? "0" : "1");
      return !c;
    });
  };
  const go = (next: View | null) => {
    setExpanded(false);
    pages.go(next);
  };
  // With the player open, Back closes it and stays on the page under it.
  const goBack = pages.back;
  const back = useCallback(() => {
    if (expanded) setExpanded(false);
    else goBack();
  }, [expanded, goBack]);
  useBackShortcuts(back);
  const playlistDeleted = (id: string, title: string) => {
    pages.removePlaylist(id);
    playlists.deleted(id);
    forgetSaved("playlists");
    forgetPage({ kind: "playlist", id });
    notify(`Deleted ${title}`);
  };
  const showSearch = () => {
    go(null);
    searchInput.current?.focus();
  };

  const play = async (tracks: Track[], id: TrackId | null, from?: PlayFrom) => {
    if (id !== null) {
      if (tracks.length > 0) player.playTrack(tracks, id, from);
      return;
    }
    if ((await player.shufflePlay(tracks, from)) === "fallback") {
      notify("Could not reach YouTube Music's shuffle, so this was shuffled here");
    }
  };
  /** Rates a song, from the player bar or a song's menu, and says what happened. */
  const rate = (videoId: VideoId, value: Rating) => {
    const before = player.ratingOf(videoId);
    void player
      .rate(videoId, value)
      .then(() => {
        if (value === "like") notify("Saved to Liked Music");
        else if (before === "like") notify("Removed from Liked Music");
        // A liked song is a saved one, so the library's Songs chip changes too.
        if (value === "like" || before === "like") forgetSaved("songs");
      })
      .catch((error: unknown) => notify(errorMessage(error)));
  };
  // Null for a local file or while signed out: the rating is the account's.
  const playingId = player.track === null ? null : videoIdFromTrackId(player.track.id);
  const playingRating = playingId === null ? null : player.ratingOf(playingId);
  const rating =
    playingRating !== null && playingId !== null
      ? { rating: playingRating, onRate: (value: Rating) => rate(playingId, value) }
      : null;
  const browse: BrowseActions = {
    currentId: player.track?.id ?? null,
    playing: player.playback.status === "playing",
    onToggle: player.toggle,
    onPlay: play,
    onOpen: go,
  };
  // Playing or opening a result is what makes a search worth remembering,
  // not each pause in typing.
  const searchActions: BrowseActions = {
    ...browse,
    onPlay: (tracks, id, from) => {
      remember(query);
      return play(tracks, id, from);
    },
    onOpen: (next) => {
      remember(query);
      go(next);
    },
  };
  /** Records a search where the setting keeps them, leaving the results as they are. */
  const remember = (searched: string) => {
    searchHistory.record(searched);
    youtube.record(searched);
  };
  /** Records a search and, kept on the account, shows the account's results for it. */
  const submit = (searched: string) => {
    searchHistory.record(searched);
    youtube.submit(searched);
  };
  const searchAgain = (past: string) => {
    setQuery(past);
    submit(past);
    // The button picked from the keyboard is about to unmount, so focus goes
    // back to the box rather than the page.
    searchInput.current?.focus();
    go(null);
  };
  const interactions: Interactions = {
    signedIn,
    play,
    enqueue: (tracks, at) => {
      // An album or playlist's greyed-out songs stay out, as when it plays.
      const playable = tracks.filter(isPlayable);
      if (playable.length === 0) return;
      player.dispatch({ type: at === "next" ? "enqueueNext" : "enqueueLast", tracks: playable });
    },
    open: go,
    notify,
    libraryChanged: () => {
      playlists.reload();
      forgetSaved();
    },
    playlistCreated: playlists.created,
    playlistDeleted,
    ratingOf: player.ratingOf,
    rate,
  };

  return (
    <InteractionsProvider value={interactions}>
      <div className="flex h-full flex-col bg-background text-foreground">
        <TitleBar />

        <div className="relative flex min-h-0 flex-1">
          {/* Outside the area the expanded player covers, so the library stays
              reachable with the player open. */}
          {/* Holds the rail's width while the expanded sidebar floats. */}
          <div className={cn("relative z-20 flex shrink-0", narrow && "w-16")}>
            <Sidebar
              collapsed={narrow ? !narrowExpanded : collapsed}
              overlay={narrow}
              onToggleCollapsed={toggleSidebar}
              current={expanded ? "player" : view ? viewKey(view) : null}
              onSearch={() => {
                setNarrowExpanded(false);
                showSearch();
              }}
              onNavigate={(next) => {
                setNarrowExpanded(false);
                go(next);
              }}
              playlists={playlists.playlists}
              folders={library.folders}
              covers={library.covers}
              localCount={library.all.length}
              report={library.report}
              loading={library.loading || playlists.loading}
              onAddFolder={() => void library.addFolder()}
              onRemoveFolder={(path) => void library.removeFolder(path)}
              onRefresh={() => {
                playlists.reload();
                forgetSaved();
                if (library.folders.length > 0) void library.rescan();
              }}
            />
          </div>
          {/* Dims the page under the floating sidebar; a click outside closes it. */}
          {narrow && narrowExpanded && (
            <div
              aria-hidden
              className="absolute inset-0 z-15 bg-black/50"
              onClick={() => setNarrowExpanded(false)}
            />
          )}

          <div className="flex min-w-0 flex-1 flex-col">
            {/* Above the area the expanded player covers, like the sidebar, so
                search and settings stay reachable with the player open. */}
            <div className="flex items-center gap-3 px-4 py-3">
              {(depth > 0 || expanded) && (
                <IconButton label="Back" size="icon" onClick={back} className="shrink-0">
                  <IconArrowLeft size={18} stroke={1.75} />
                </IconButton>
              )}
              <SearchBar
                inputRef={searchInput}
                query={query}
                onQuery={(next) => {
                  setQuery(next);
                  // Typing is a new search, so it shows the results.
                  go(null);
                }}
                onClear={() => setQuery("")}
                onSubmit={() => submit(query)}
                onFocusedChange={setSearchFocused}
                recent={recentInBox ? searchHistory.recent : []}
                onSearch={searchAgain}
              />
              <AccountMenu
                state={account}
                onSettings={() => go({ kind: "settings", id: "" })}
                onRecap={() => go({ kind: "recap", id: "" })}
              />
            </div>

            <div className="relative flex min-h-0 flex-1">
              <main className="flex min-w-0 flex-1 flex-col">
                {/* Keyed by position in history, so each screen mounts fresh. */}
                <ScrollArea
                  key={`${depth}:${view ? viewKey(view) : "search"}`}
                  viewportRef={pages.setViewport}
                  onScrollCapture={pages.onScroll}
                  className="min-h-0 flex-1"
                >
                  <ScrollParent value={viewport}>
                    <div className="px-2 pb-2">
                      {view?.kind === "settings" ? (
                        <SettingsView
                          settings={settings}
                          library={library}
                          updates={updates}
                          account={account}
                        />
                      ) : view?.kind === "recap" ? (
                        <Suspense fallback={null}>
                          <RecapView
                            actions={browse}
                            keepingHistory={settings.settings.keepListeningHistory}
                          />
                        </Suspense>
                      ) : view?.kind === "library" ? (
                        <LibraryView
                          account={account.account?.name ?? null}
                          playlists={playlists.playlists}
                          folders={library.folders}
                          covers={library.covers}
                          local={library.all}
                          localLoading={library.loading}
                          actions={browse}
                          onNavigate={go}
                        />
                      ) : view?.kind === "discography" ? (
                        <DiscographyPage view={view} onOpen={go} />
                      ) : view?.kind === "artist-library" ? (
                        <ArtistLibraryPage
                          view={view}
                          account={account.account?.name ?? null}
                          local={library.all}
                          actions={browse}
                        />
                      ) : view?.kind === "local" ? (
                        <LocalView
                          folder={view.id}
                          all={library.all}
                          cover={library.covers[view.id]}
                          actions={browse}
                        />
                      ) : view ? (
                        <BrowseView
                          route={view}
                          actions={browse}
                          account={account.account?.name ?? null}
                          local={library.all}
                        />
                      ) : (
                        <SearchPage
                          query={query}
                          local={library.matches}
                          youtube={youtube}
                          actions={searchActions}
                          recent={
                            searchHistory.recent.length > 0 && (
                              <RecentSearches
                                recent={searchHistory.recent}
                                onSearch={searchAgain}
                                onRemoved={() => searchInput.current?.focus()}
                              />
                            )
                          }
                        />
                      )}
                    </div>
                  </ScrollParent>
                </ScrollArea>
              </main>

              {expanded && (
                <FullPlayer
                  track={player.track}
                  lease={player.lease}
                  queue={player.queue}
                  playingFrom={player.playingFrom}
                  filling={player.filling}
                  autoplay={player.autoplay}
                  onAutoplay={player.setAutoplay}
                  onJump={(trackId) => player.dispatch({ type: "jumpTo", trackId })}
                  onRemove={(trackId) => player.dispatch({ type: "remove", trackId })}
                  onMove={(from, to) => player.dispatch({ type: "move", from, to })}
                  onClear={() => player.dispatch({ type: "clear" })}
                  onTune={player.tune}
                  onCollapse={() => setExpanded(false)}
                  rating={rating}
                  onOpen={go}
                  stats={settings.settings.statsForNerds}
                  onCloseStats={() => settings.update({ statsForNerds: false })}
                />
              )}
            </div>
          </div>
        </div>

        <NowPlaying
          track={player.track}
          playback={player.playback}
          position={player.position}
          repeat={player.queue.repeat}
          shuffle={player.queue.shuffle}
          onToggle={player.toggle}
          onNext={player.next}
          onPrevious={player.previous}
          onSeek={player.seek}
          volume={player.volume}
          unmutedVolume={props.volume.unmuted}
          onVolume={player.setVolume}
          onRepeat={player.setRepeat}
          onShuffle={player.setShuffle}
          expanded={expanded}
          onToggleExpanded={() => setExpanded((open) => !open)}
          device={player.playingFrom?.device ?? null}
          rating={rating}
          onOpen={go}
          degraded={player.lease?.degraded ?? null}
        />
        <UpdateNotice updates={updates} />
      </div>
    </InteractionsProvider>
  );
}

/** A snackbar with only a message, for what an action did. */
function notify(message: string) {
  showSnackbar({ message });
}
