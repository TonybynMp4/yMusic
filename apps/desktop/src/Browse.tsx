import {
  IconArrowsShuffle,
  IconDisc,
  IconHeart,
  IconPencil,
  IconPlayerPlayFilled,
  IconPlaylist,
  IconRefresh,
  IconUser,
} from "@tabler/icons-react";
import type {
  AlbumPage,
  ArtistPage,
  BrowseCard,
  PlaylistPage,
  Thumbnail,
  Track,
  TrackId,
} from "@ymusic/core";
import type { LocalTrack } from "@ymusic/ipc";

import { useCallback, useState, type CSSProperties } from "react";

import { Art } from "@/components/Art";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { formatTotal } from "./format.ts";
import {
  InteractionArea,
  InteractionButton,
  PRIVACY_LABELS,
  usePlaylistEditing,
  useReplaceSaved,
  type Subject,
} from "./Interactions.tsx";
import { EditRadio } from "./RadioChips.tsx";
import { TrackList } from "./TrackList.tsx";
import { useArtistLibrary } from "./useArtistLibrary.ts";
import { useBrowse, type Route } from "./useBrowse.ts";
import { LIKED_MUSIC } from "./libraryPlaylists.ts";
import type { PlayFrom } from "./usePlayer.ts";

/** What a browse page needs of the player and the navigation stack. */
export interface BrowseActions {
  currentId: TrackId | null;
  /** Whether the current track is playing rather than paused. */
  playing: boolean;
  onToggle: () => void;
  /**
   * Plays `tracks` from `id`; with no `id`, from a random track, shuffled.
   * `from` lets the queue keep growing, with the rest of a playlist or a radio.
   */
  onPlay: (tracks: Track[], id: TrackId | null, from?: PlayFrom) => void | Promise<void>;
  onOpen: (route: Route) => void;
}

export function BrowseView({
  route,
  actions,
  account,
  local,
}: {
  route: Route;
  actions: BrowseActions;
  /** The signed-in account's name, null signed out. */
  account: string | null;
  /** Every local track, for an artist page's "In your library". */
  local: readonly LocalTrack[];
}) {
  const state = useBrowse(route);
  if (state.status === "loading") return <Loading round={route.kind === "artist"} />;
  if (state.status === "error") {
    return (
      <div className="flex flex-col items-center gap-1 px-8 py-24 text-center">
        <p className="text-sm">Could not open this page</p>
        <p className="text-xs text-muted-foreground">{state.error}</p>
      </div>
    );
  }
  const { page } = state;
  /** Every play on the page queues from it, which also names the queue. */
  const playingFrom = (from: PlayFrom): BrowseActions => ({
    ...actions,
    onPlay: (tracks: Track[], id: TrackId | null) => actions.onPlay(tracks, id, from),
  });
  switch (page.kind) {
    case "album": {
      const { title, audioPlaylistId } = page.page;
      const from: PlayFrom = { kind: "list", title, playlistId: audioPlaylistId };
      return <Album page={page.page} actions={playingFrom(from)} route={route} />;
    }
    case "playlist": {
      // Queue the whole playlist, including the rows still loading.
      const from: PlayFrom = { kind: "playlist", id: route.id, title: page.page.title };
      return (
        <Playlist
          page={page.page}
          loadingMore={state.loadingMore}
          resume={state.resume}
          actions={playingFrom(from)}
          route={route}
        />
      );
    }
    case "artist": {
      const { name, topSongsPlaylistId } = page.page;
      const from: PlayFrom = { kind: "list", title: name, playlistId: topSongsPlaylistId };
      return (
        <Artist
          page={page.page}
          actions={playingFrom(from)}
          route={route}
          account={account}
          local={local}
        />
      );
    }
  }
}

function Album({
  page,
  actions,
  route,
}: {
  page: AlbumPage;
  actions: BrowseActions;
  route: Route;
}) {
  return (
    <>
      <Header
        thumbnails={page.thumbnails}
        title={page.title}
        byline={page.artists.map((artist, i) => (
          <span key={`${artist.name}:${i}`}>
            {i > 0 && ", "}
            {artist.channelId ? (
              <button
                type="button"
                onClick={() => actions.onOpen({ kind: "artist", id: artist.channelId! })}
                className="hover:underline"
              >
                {artist.name}
              </button>
            ) : (
              artist.name
            )}
          </span>
        ))}
        subtitle={page.subtitle}
        tracks={page.tracks}
        actions={actions}
        subject={{ kind: "collection", route }}
      />
      <TrackList
        tracks={page.tracks}
        currentId={actions.currentId}
        playing={actions.playing}
        onToggle={actions.onToggle}
        onPlay={(id) => actions.onPlay(page.tracks, id)}
        onOpen={actions.onOpen}
        hideAlbum
      />
    </>
  );
}

function Playlist({
  page,
  loadingMore,
  resume,
  actions,
  route,
}: {
  page: PlaylistPage;
  loadingMore: boolean;
  /** Set when the rest of the playlist failed to load: fetches it again. */
  resume: (() => void) | undefined;
  actions: BrowseActions;
  route: Route;
}) {
  // The same icons as the sidebar: Liked Music always shows the heart, and a
  // playlist whose artwork is missing shows the playlist icon.
  const liked = route.id === LIKED_MUSIC;
  const editing = usePlaylistEditing(page);
  const replaceSaved = useReplaceSaved();
  // Every row is in: not still loading, and not stopped early by a failure.
  const complete = !loadingMore && !resume;
  // YouTube's count and length until every row is in, then the rows' own,
  // which follow your edits.
  const count = complete ? page.tracks.length : (page.trackCount ?? page.tracks.length);
  const total = page.tracks.reduce((sum, track) => sum + (track.durationMs ?? 0), 0);
  const length = complete ? (total > 0 ? formatTotal(total) : null) : page.length;
  return (
    <>
      <Header
        thumbnails={liked ? [] : page.thumbnails}
        fallback={
          liked ? <IconHeart size={64} stroke={1.25} /> : <IconPlaylist size={64} stroke={1.25} />
        }
        title={page.title}
        byline={page.owner?.name}
        subtitle={[page.subtitle, page.privacy && PRIVACY_LABELS[page.privacy]]
          .filter(Boolean)
          .join(" • ")}
        details={[`${count} ${count === 1 ? "song" : "songs"}`, length].filter(Boolean).join(" • ")}
        description={page.description}
        tracks={page.tracks}
        actions={actions}
        subject={{ kind: "collection", route }}
        extra={
          <>
            {editing && (
              <Button variant="outline" className="rounded-full" onClick={editing.edit}>
                <IconPencil size={16} stroke={1.75} />
                Edit
              </Button>
            )}
            <EditRadio
              radio={route.id}
              variant="button"
              // As on Android: open the edited mix's page, and move a saved mix's library entry to it.
              onPlay={(_tracks, _cover, radio) => {
                if (page.saved === true) void replaceSaved(route.id, radio);
                actions.onOpen({ kind: "playlist", id: radio });
              }}
            />
          </>
        }
      />
      <TrackList
        tracks={page.tracks}
        currentId={actions.currentId}
        playing={actions.playing}
        onToggle={actions.onToggle}
        onPlay={(id) => actions.onPlay(page.tracks, id)}
        onOpen={actions.onOpen}
        // Rows move and go only once all are in: the queue follows a loading
        // playlist by how many rows it has, and a move past the last row
        // loaded would land after rows that never arrived.
        editing={
          editing && complete ? { onRemove: editing.remove, onMove: editing.move } : undefined
        }
      />
      {loadingMore && (
        <p className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
          <Spinner size={14} />
          Loading more songs ({page.tracks.length} so far)
        </p>
      )}
      {resume && (
        <div className="flex items-center justify-center gap-3 py-4 text-xs text-muted-foreground">
          Couldn't load the rest of this playlist
          <Button variant="outline" size="sm" onClick={resume}>
            <IconRefresh />
            Retry
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * YouTube Music's artist page: the name, description and buttons over the
 * banner's lower edge, the top songs, then a row of cards per shelf.
 */
function Artist({
  page,
  actions,
  route,
  account,
  local,
}: {
  page: ArtistPage;
  actions: BrowseActions;
  route: Route;
  account: string | null;
  local: readonly LocalTrack[];
}) {
  const playlistId = page.topSongsPlaylistId;
  return (
    <>
      {/* The banner is a backdrop of capped height rather than a full-width
          image at its own aspect, which on a wide window fills the screen.
          The block is at least as tall as the banner, so what follows starts
          below it, and grows past it when the description is expanded. */}
      <div
        className="relative isolate mb-4 flex min-h-(--banner) flex-col justify-end"
        style={{ "--banner": "clamp(240px, 40vh, 380px)" } as CSSProperties}
      >
        <div className="absolute inset-x-0 top-0 -z-10 h-(--banner) overflow-hidden rounded-xl">
          <Art
            thumbnails={page.thumbnails}
            width={1200}
            lazy={false}
            className="size-full object-[center_25%]"
            fallback={null}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-background via-background/70 to-background/0" />
        </div>
        <div className="flex items-end gap-6 px-4 pt-24 pb-1">
          <Art
            thumbnails={page.avatar}
            width={144}
            lazy={false}
            className="size-36 shrink-0 rounded-full shadow-lg"
            fallback={<IconUser size={48} stroke={1.25} />}
          />
          <div className="flex min-w-0 flex-col gap-3">
            <h1 className="text-4xl font-bold tracking-tight">{page.name}</h1>
            {page.description && <Description text={page.description} />}
            <PlayButtons
              tracks={page.topSongs}
              actions={actions}
              subject={{ kind: "collection", route }}
            />
          </div>
        </div>
      </div>

      {page.topSongs.length > 0 && (
        <section className="mb-6">
          <div className="flex items-baseline justify-between px-3">
            <h2 className="mb-2 text-xl font-semibold">Top songs</h2>
            {playlistId && (
              <Button
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => actions.onOpen({ kind: "playlist", id: playlistId })}
              >
                Show all
              </Button>
            )}
          </div>
          <TrackList
            tracks={page.topSongs}
            currentId={actions.currentId}
            playing={actions.playing}
            onToggle={actions.onToggle}
            onPlay={(id) => actions.onPlay(page.topSongs, id)}
            onOpen={actions.onOpen}
          />
        </section>
      )}

      <InYourLibrary
        key={page.id}
        account={account}
        id={page.id}
        name={page.name}
        local={local}
        actions={actions}
      />

      {page.shelves.map((shelf) => (
        <Shelf key={shelf.title} title={shelf.title} cards={shelf.cards} onOpen={actions.onOpen} />
      ))}
    </>
  );
}

/** Rows "In your library" shows until Show all. */
const LIBRARY_ROWS = 5;

/**
 * The artist's songs in your library: the account's, then local files tagged
 * with the artist's name. Hidden when there are none.
 */
function InYourLibrary({
  account,
  id,
  name,
  local,
  actions,
}: {
  account: string | null;
  id: string;
  name: string;
  local: readonly LocalTrack[];
  actions: BrowseActions;
}) {
  const { tracks, loading } = useArtistLibrary(account, id, name, local);
  const [all, setAll] = useState(false);
  // Nothing until there is something to show: most artists have no songs in
  // the library, and a heading over placeholders that then goes would move
  // the shelves under the pointer.
  if (tracks.length === 0) return null;
  const shown = all ? tracks : tracks.slice(0, LIBRARY_ROWS);
  return (
    <section className="mb-6">
      <ShelfHeader
        title="In your library"
        action={
          !loading &&
          tracks.length > LIBRARY_ROWS && (
            <Button
              variant="outline"
              size="sm"
              className="rounded-full"
              aria-expanded={all}
              onClick={() => setAll((a) => !a)}
            >
              {all ? "Show less" : "Show all"}
            </Button>
          )
        }
      />
      {/* Local rows wait for the account's songs, which go above them, so
          they don't get pushed down under the pointer. */}
      {loading ? (
        <div className="flex flex-col gap-2 px-3">
          {Array.from({ length: 2 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : (
        <TrackList
          tracks={shown}
          currentId={actions.currentId}
          playing={actions.playing}
          onToggle={actions.onToggle}
          // The whole section queues, the rows past Show all included.
          onPlay={(trackId) => actions.onPlay(tracks, trackId)}
          onOpen={actions.onOpen}
        />
      )}
    </section>
  );
}

/**
 * Two lines until More, then the whole text in paragraphs, as YouTube Music
 * does. More only shows when two lines cut the text off.
 */
function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  // Measured while the clamped paragraph is mounted, and again as its width
  // changes. Keyed by the text, so a new description is measured afresh.
  const clamp = useCallback((el: HTMLParagraphElement) => {
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="typography max-w-2xl text-muted-foreground">
      {open ? (
        paragraphs.map((p, i) => (
          <p key={i} className="whitespace-pre-line">
            {p}
          </p>
        ))
      ) : (
        <p key={text} ref={clamp} className="line-clamp-2">
          {paragraphs.join(" ")}
        </p>
      )}
      {(open || clipped) && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="mt-1 cursor-pointer font-medium text-foreground outline-none hover:underline focus-visible:underline"
        >
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

export function Header(props: {
  thumbnails: Thumbnail[];
  /** Drawn in place of artwork, for pages that have none. */
  fallback?: React.ReactNode;
  title: string;
  byline?: React.ReactNode;
  subtitle: string | null;
  /** A second summary line: how many songs, how long. */
  details?: string | undefined;
  description?: string | null | undefined;
  tracks: Track[];
  actions: BrowseActions;
  /** What the page's menu acts on. The "Local files" page has none. */
  subject?: Subject | undefined;
  /** More buttons beside Play and Shuffle. */
  extra?: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex items-end gap-6 px-3 pt-2">
      <Art
        thumbnails={props.thumbnails}
        width={192}
        lazy={false}
        className="size-48 shrink-0 rounded-lg shadow-lg"
        fallback={props.fallback}
      />
      <div className="flex min-w-0 flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight">{props.title}</h1>
        {props.byline && <p className="text-sm">{props.byline}</p>}
        {props.subtitle && <p className="text-xs text-muted-foreground">{props.subtitle}</p>}
        {props.details && <p className="text-xs text-muted-foreground">{props.details}</p>}
        {props.description && <Description text={props.description} />}
        <PlayButtons
          tracks={props.tracks}
          actions={props.actions}
          subject={props.subject}
          extra={props.extra}
        />
      </div>
    </div>
  );
}

function PlayButtons({
  tracks,
  actions,
  subject,
  extra,
}: {
  tracks: Track[];
  actions: BrowseActions;
  subject?: Subject | undefined;
  extra?: React.ReactNode;
}) {
  const empty = tracks.length === 0;
  /** YouTube Music's shuffle waits on the server, so the button shows it is working. */
  const [shuffling, setShuffling] = useState(false);
  const shuffle = async () => {
    setShuffling(true);
    try {
      await actions.onPlay(tracks, null);
    } finally {
      setShuffling(false);
    }
  };
  return (
    <div className="mt-1 flex items-center gap-2">
      <Button
        className="rounded-full bg-foreground text-background hover:bg-foreground/90"
        disabled={empty}
        onClick={() => actions.onPlay(tracks, tracks[0]!.id)}
      >
        <IconPlayerPlayFilled size={16} />
        Play
      </Button>
      <Button
        variant="outline"
        className="rounded-full"
        disabled={empty || shuffling}
        onClick={() => void shuffle()}
      >
        {shuffling ? <Spinner /> : <IconArrowsShuffle size={16} stroke={1.75} />}
        Shuffle
      </Button>
      {extra}
      {subject && <InteractionButton subject={subject} size="icon" />}
    </div>
  );
}

/** A horizontally scrolling row of cards, as YouTube Music lays out a shelf. */
export function Shelf({
  title,
  cards,
  onOpen,
  action,
}: {
  title: string;
  cards: BrowseCard[];
  onOpen: (route: Route) => void;
  /** Beside the title, such as search's "Show all". */
  action?: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <ShelfHeader title={title} action={action} />
      <div className="flex gap-4 overflow-x-auto px-3 pb-2">
        {cards.map((card) => (
          <Card key={`${card.kind}:${card.id}`} card={card} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

/** A shelf's title, with an action such as "Show all" at the other end. */
export function ShelfHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between px-3">
      <h2 className="mb-2 text-xl font-semibold">{title}</h2>
      {action}
    </div>
  );
}

export function Card({ card, onOpen }: { card: BrowseCard; onOpen: (route: Route) => void }) {
  // Artists are round, everything else square: YouTube Music's own cue.
  const round = card.kind === "artist";
  const route: Route = { kind: card.kind, id: card.id };
  const subject: Subject = { kind: "collection", route };
  return (
    <InteractionArea subject={subject} className="group relative w-40 shrink-0">
      <button
        type="button"
        onClick={() => onOpen(route)}
        className="group/open flex w-full flex-col gap-2 text-left outline-none"
      >
        <Art
          thumbnails={card.thumbnails}
          width={160}
          className={cn(
            "size-40 transition-opacity group-hover:opacity-80",
            round ? "rounded-full" : "rounded-md",
          )}
          fallback={
            round ? <IconUser size={32} stroke={1.5} /> : <IconDisc size={32} stroke={1.5} />
          }
        />
        <span className={cn("min-w-0", round && "text-center")}>
          <span className="line-clamp-2 text-sm group-focus-visible/open:underline">
            {card.title}
          </span>
          {card.subtitle && (
            <span className="block truncate text-xs text-muted-foreground">{card.subtitle}</span>
          )}
        </span>
      </button>
      <InteractionButton
        subject={subject}
        className="absolute top-1 right-1 bg-black/50 text-white opacity-0 group-hover:opacity-100 hover:bg-black/70 hover:text-white focus-visible:opacity-100 data-popup-open:opacity-100"
      />
    </InteractionArea>
  );
}

function Loading({ round }: { round: boolean }) {
  return (
    <div className="flex flex-col gap-4 px-3 pt-2">
      <div className="flex items-end gap-6">
        <Skeleton className={cn("size-48", round && "rounded-full")} />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-40" />
        </div>
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
