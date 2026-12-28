import { shareText } from "@choochmeque/tauri-plugin-sharekit-api";
import {
  IconAdjustmentsHorizontal,
  IconArrowsShuffle,
  IconBroadcast,
  IconDisc,
  IconDotsVertical,
  IconFolderOpen,
  IconFolderSearch,
  IconLibraryMinus,
  IconLibraryPlus,
  IconPencil,
  IconPin,
  IconPinFilled,
  IconPinnedOff,
  IconPlayerTrackNext,
  IconPlaylist,
  IconPlaylistAdd,
  IconPlaylistX,
  IconPlus,
  IconShare3,
  IconThumbDown,
  IconThumbDownFilled,
  IconThumbUp,
  IconThumbUpFilled,
  IconTrash,
  IconUser,
  IconUserMinus,
  IconUserPlus,
} from "@tabler/icons-react";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import { isTauri, libraryOpenFolder, libraryReveal } from "@ymusic/ipc";
import {
  isPlayable,
  sourceOf,
  videoIdFromTrackId,
  type Artist,
  type BrowseCard,
  type PlaylistPage,
  type Track,
  type TrackId,
  type TrackOrCard,
  type VideoId,
} from "@ymusic/core";
import type { Rating } from "@ymusic/youtube/host";
import {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuFilter,
  DropdownMenuInput,
  DropdownMenuItem,
  DropdownMenuList,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useDropdownMenuFilter,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { engine } from "./engine.ts";
import { shareFailure, shareUrl, type Shared } from "./share.ts";
import { ShareDialog } from "./ShareDialog.tsx";
import { errorMessage } from "./errors.ts";
import { queryClient } from "./query.ts";
import { RadioBuilderDialog } from "./RadioBuilder.tsx";
import { toggled } from "./Rating.tsx";
import {
  patchPage,
  playlistChanged,
  refreshPage,
  settledPage,
  useBrowse,
  type Page,
  type Route,
} from "./useBrowse.ts";
import type { Pins } from "./usePins.ts";
import type { PlayFrom } from "./usePlayer.ts";
import { InteractionsContext, useInteractions, type Context } from "./interactionsContext.ts";
import { DeletePlaylistDialog, EditPlaylistDialog, NewPlaylistDialog } from "./PlaylistDialogs.tsx";
import type { RadioSeed } from "./radioSeeds.ts";

/**
 * An interaction is what you can do with a song, album, playlist or artist:
 * the menu behind a right click and behind the dots button, which show the
 * same list. What they act on comes from here, provided once by the app.
 */
export interface Interactions {
  signedIn: boolean;
  /** Plays `tracks` from `id`; with no `id`, from a random track, shuffled. */
  play: (tracks: Track[], id: TrackId | null, from?: PlayFrom) => void;
  enqueue: (tracks: Track[], at: "next" | "last") => void;
  open: (route: Route) => void;
  /** A short message about how an action went. */
  notify: (message: string) => void;
  /** The library's playlists changed, so the sidebar should refetch them. */
  libraryChanged: () => void;
  /** A playlist was just created, so the sidebar shows it before YouTube lists it. */
  playlistCreated: (card: BrowseCard) => void;
  /** A playlist was just deleted, so nothing should show it any more. */
  playlistDeleted: (id: string, title: string) => void;
  /** A song's rating as last seen; null while signed out. */
  ratingOf: (videoId: VideoId) => Rating | null;
  rate: (videoId: VideoId, rating: Rating) => void;
  pins: Pins;
}

/** A menu to show: what it acts on, and the element it was asked from. */
interface MenuRequest {
  subject: Subject;
  element: HTMLElement;
  /** Under the dots button, or at the pointer for a right click. */
  from: "button" | { x: number; y: number };
}

const OpenMenuContext = createContext<((request: MenuRequest) => void) | null>(null);

/**
 * `ratingOf` on its own, for rows. The interactions are a new object on every
 * `App` render, while `ratingOf` changes only with a rating, so a row reading
 * it from here re-renders only then.
 */
const RatingOfContext = createContext<((videoId: VideoId) => Rating | null) | null>(null);

/** `pins.pinned` on its own, for cards, as `ratingOf` is for rows. */
const PinnedContext = createContext<Pins["pinned"] | null>(null);

const SHARED_TRIGGER = "interactions-menu-trigger";

/**
 * Holds the one menu every row, card and header opens, and the dialogs a menu
 * item opens. They outlive the menu, which unmounts as soon as an item is
 * picked. A menu each cost a long list two Base UI menus per row, most of what
 * a row costs to mount, and a fast scroll outran the list.
 */
export function InteractionsProvider({
  value,
  children,
}: {
  value: Interactions;
  children: ReactNode;
}) {
  const [songs, setSongs] = useState<(() => Promise<VideoId[]>) | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [open, setOpen] = useState(false);
  const openMenu = useCallback((request: MenuRequest) => {
    setMenu(request);
    setOpen(true);
  }, []);
  // What a trigger of its own would set, for the dots to stay shown while open.
  useEffect(() => {
    if (!open || menu?.from !== "button") return;
    const element = menu.element;
    element.setAttribute("data-popup-open", "");
    return () => element.removeAttribute("data-popup-open");
  }, [open, menu]);
  const [editing, setEditing] = useState<PlaylistPage | null>(null);
  const [deleting, setDeleting] = useState<PlaylistPage | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const [radioSeeds, setRadioSeeds] = useState<RadioSeed[] | null>(null);
  const context: Context = {
    ...value,
    createPlaylist: (ids) => setSongs(() => ids),
    editPlaylist: setEditing,
    deletePlaylist: setDeleting,
    // Windows and macOS have a share sheet; Linux, and the browser in
    // development, refuse, and get the dialog instead.
    share: (url) => {
      shareText(url).catch((error: unknown) => {
        const outcome = shareFailure(error, isTauri);
        if (outcome === "dialog") setSharing(url);
        else if (outcome === "failed") value.notify(errorMessage(error));
      });
    },
    createRadio: setRadioSeeds,
  };
  return (
    <OpenMenuContext.Provider value={openMenu}>
      <RatingOfContext.Provider value={value.ratingOf}>
        <PinnedContext.Provider value={value.pins.pinned}>
          <InteractionsContext.Provider value={context}>
            {children}
            <DropdownMenu
              open={open}
              onOpenChange={setOpen}
              triggerId={SHARED_TRIGGER}
              // Kept until the menu has faded out, so it does not empty as it goes.
              onOpenChangeComplete={(isOpen) => isOpen || setMenu(null)}
            >
              {/* Never seen or pressed. Base UI links a submenu to its menu
              through the trigger, so a menu without one breaks its submenus. */}
              <DropdownMenuTrigger
                id={SHARED_TRIGGER}
                nativeButton={false}
                render={
                  <span aria-hidden tabIndex={-1} className="pointer-events-none fixed size-0" />
                }
              />
              {menu && <SharedMenu menu={menu} />}
            </DropdownMenu>
            <NewPlaylistDialog songs={songs} onClose={() => setSongs(null)} />
            <EditPlaylistDialog page={editing} onClose={() => setEditing(null)} />
            <DeletePlaylistDialog page={deleting} onClose={() => setDeleting(null)} />
            <ShareDialog
              url={sharing}
              onClose={() => setSharing(null)}
              onError={(error) => value.notify(errorMessage(error))}
            />
            <RadioBuilderDialog
              seeds={radioSeeds}
              signedIn={value.signedIn}
              onClose={() => setRadioSeeds(null)}
              onPlay={(tracks, cover, radio) =>
                value.play(tracks, tracks[0]!.id, {
                  kind: "list",
                  title: cover?.title ?? "Mix",
                  radio,
                  ...(cover ? { thumbnails: cover.thumbnails } : {}),
                })
              }
            />
          </InteractionsContext.Provider>
        </PinnedContext.Provider>
      </RatingOfContext.Provider>
    </OpenMenuContext.Provider>
  );
}

function SharedMenu({ menu }: { menu: MenuRequest }) {
  const { from, element } = menu;
  const placement =
    from === "button"
      ? ({ anchor: element, align: "end" } as const)
      : ({
          anchor: {
            getBoundingClientRect: () =>
              DOMRect.fromRect({ x: from.x, y: from.y, width: 0, height: 0 }),
          },
          align: "start",
          sideOffset: 2,
        } as const);
  return (
    <DropdownMenuContent
      {...placement}
      // Back to the dots for the keyboard; a right-clicked row takes no focus.
      finalFocus={from === "button" ? () => element : false}
      className="w-56"
      {...contained}
    >
      <Items subject={menu.subject} />
    </DropdownMenuContent>
  );
}

function useOpenMenu(): (request: MenuRequest) => void {
  const open = useContext(OpenMenuContext);
  if (open === null) throw new Error("menu opened outside InteractionsProvider");
  return open;
}

/** Opens the radio builder with nothing picked yet. */
export function useCreateRadio(): () => void {
  const x = useInteractions();
  return () => x.createRadio([]);
}

/** Whether an account is signed in. */
export function useSignedIn(): boolean {
  return useInteractions().signedIn;
}

/**
 * Moves a library entry from one playlist to another: what editing a saved
 * mix does, since the edited mix is a new playlist id. Saves the new one
 * first, so a failure halfway leaves both rather than neither.
 */
export function useReplaceSaved(): (from: string, to: string) => Promise<void> {
  const x = useInteractions();
  return async (from, to) => {
    try {
      await engine.setSaved(to, true);
      await engine.setSaved(from, false);
      patchSaved({ kind: "playlist", id: from }, false);
      patchSaved({ kind: "playlist", id: to }, true);
      x.notify("Mix updated in your library");
    } catch (error) {
      x.notify(errorMessage(error));
    } finally {
      // The new mix's page opened while the saves were in flight, so a copy
      // fetched meanwhile may say it is not saved: fetch both again.
      playlistChanged(from);
      playlistChanged(to);
      x.libraryChanged();
    }
  };
}

function patchSaved(route: Route, saved: boolean): void {
  patchPage(route, (p) =>
    p.kind === "artist" ? p : ({ ...p, page: { ...p.page, saved } } as Page),
  );
}

/** Shows a short message at the bottom of the window. */
export function useNotify(): (message: string) => void {
  return useInteractions().notify;
}

/** Opens the "New playlist" dialog for an empty playlist, or null while signed out. */
export function useNewPlaylist(): (() => void) | null {
  const x = useInteractions();
  if (!x.signedIn) return null;
  return () => x.createPlaylist(() => Promise.resolve([]));
}

/** What the owner of a playlist can do to it from its page. */
export interface PlaylistEditing {
  /** Opens the edit dialog. */
  edit: () => void;
  /** Removes the row at `index`. */
  remove: (index: number) => void;
  /** Moves the row at `from` to `to`, as a drag drops it. */
  move: (from: number, to: number) => void;
}

/**
 * Editing for a playlist page, or null when it is not yours. Each change
 * shows at once and goes to YouTube after; if YouTube refuses it, the page is
 * fetched again so it shows what YouTube has.
 */
export function usePlaylistEditing(page: PlaylistPage): PlaylistEditing | null {
  const x = useInteractions();
  if (!page.editable || !x.signedIn) return null;
  const route: Route = { kind: "playlist", id: page.id };
  const patch = (change: (page: PlaylistPage) => PlaylistPage) =>
    patchPage(route, (p) => (p.kind === "playlist" ? { ...p, page: change(p.page) } : p));
  const send = (action: Promise<void>, done: string) =>
    action.then(
      () => x.notify(done),
      (error: unknown) => {
        x.notify(errorMessage(error));
        refreshPage(route);
      },
    );
  return {
    edit: () => x.editPlaylist(page),
    remove: (index) => {
      const track = page.tracks[index];
      const itemId = page.itemIds[index];
      const videoId = track && videoIdFromTrackId(track.id);
      if (!itemId || !videoId) {
        x.notify("YouTube did not say how to remove this song");
        return;
      }
      // Found again by its id, which is the row's own even if the page has moved on.
      patch((p) => {
        const at = p.itemIds.indexOf(itemId);
        if (at < 0) return p;
        return {
          ...p,
          tracks: p.tracks.toSpliced(at, 1),
          itemIds: p.itemIds.toSpliced(at, 1),
          trackCount: p.trackCount === null ? null : Math.max(0, p.trackCount - 1),
        };
      });
      void send(
        engine.removeFromPlaylist(page.id, [{ videoId, itemId }]),
        `Removed from ${page.title}`,
      );
    },
    move: (from, to) => {
      const itemId = page.itemIds[from];
      const track = page.tracks[from];
      if (!itemId || !track || from === to) return;
      const itemIds = page.itemIds.toSpliced(from, 1).toSpliced(to, 0, itemId);
      // YouTube places the row before the one that ends up after it.
      const before = itemIds[to + 1];
      if (before === null) {
        x.notify("YouTube did not say how to move this song");
        return;
      }
      patch((p) => {
        const at = p.itemIds.indexOf(itemId);
        if (at < 0) return p;
        const moved = p.tracks[at]!;
        return {
          ...p,
          tracks: p.tracks.toSpliced(at, 1).toSpliced(to, 0, moved),
          itemIds: p.itemIds.toSpliced(at, 1).toSpliced(to, 0, itemId),
        };
      });
      void send(engine.moveInPlaylist(page.id, itemId, before ?? null), "Playlist saved");
    },
  };
}

/**
 * Whether the account dislikes a song, as last seen. Its row is dimmed for
 * it, as YouTube Music dims disliked songs in a list.
 */
export function useDisliked(track: Track): boolean {
  const ratingOf = useContext(RatingOfContext);
  if (ratingOf === null) throw new Error("ratings read outside InteractionsProvider");
  const videoId = videoIdFromTrackId(track.id);
  return videoId !== null && ratingOf(videoId) === "dislike";
}

/** The pin beside a card's second line, when it is pinned. */
export function PinnedMark({ item }: { item: TrackOrCard }) {
  const pinned = useContext(PinnedContext);
  if (pinned === null) throw new Error("pins read outside InteractionsProvider");
  if (!pinned(item)) return null;
  return (
    <IconPinFilled
      size={12}
      role="img"
      aria-label="Pinned"
      className="shrink-0 text-muted-foreground"
    />
  );
}

/**
 * What a menu acts on. A collection is anything with a YouTube Music page of
 * its own; a folder is one of the local library's.
 */
export type Subject =
  /**
   * `onRemove` is set on a queue row, which the song can be removed from, and
   * `onRemoveFromPlaylist` on a row of one of your playlists.
   */
  | { kind: "song"; track: Track; onRemove?: () => void; onRemoveFromPlaylist?: () => void }
  /** `card` is what it was opened from, when that was a card: it says whether it is pinned. */
  | { kind: "collection"; route: Route; card?: BrowseCard }
  | { kind: "folder"; path: string };

type AreaProps = React.HTMLAttributes<HTMLElement> & {
  subject: Subject | null;
  render?: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
};

/**
 * Right-clicking anywhere in it opens the subject's menu. Renders a `div`
 * unless given `render`; with no subject, just that element.
 */
export function InteractionArea({ subject, render, ...props }: AreaProps) {
  const openMenu = useOpenMenu();
  const area: React.HTMLAttributes<HTMLElement> =
    subject === null
      ? props
      : {
          ...props,
          onContextMenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            const element = event.currentTarget;
            // The keyboard's menu key has no pointer: open at the element.
            const fromKeyboard = event.clientX === 0 && event.clientY === 0;
            const box = element.getBoundingClientRect();
            openMenu({
              subject,
              element,
              from: fromKeyboard
                ? { x: box.left, y: box.bottom }
                : { x: event.clientX, y: event.clientY },
            });
          },
        };
  return isValidElement(render) ? cloneElement(render, area) : <div {...area} />;
}

/** The same menu behind a dots button, as YouTube Music puts on rows, cards and headers. */
export function InteractionButton({
  subject,
  className,
  size = "icon-sm",
}: {
  subject: Subject;
  className?: string;
  size?: "icon-xs" | "icon-sm" | "icon";
}) {
  const openMenu = useOpenMenu();
  return (
    <Button
      variant="ghost"
      size={size}
      aria-label="More actions"
      aria-haspopup="menu"
      className={cn("rounded-full", className)}
      onClick={(event) => {
        event.stopPropagation();
        openMenu({ subject, element: event.currentTarget, from: "button" });
      }}
    >
      <IconDotsVertical size={17} stroke={1.75} />
    </Button>
  );
}

/**
 * The popup is portalled, but React still bubbles its events to whatever
 * holds the menu: a click would play the row, a right click reopen the menu.
 */
const contained = {
  onClick: (event: React.MouseEvent) => event.stopPropagation(),
  onContextMenu: (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  },
};

function Items({ subject }: { subject: Subject }) {
  switch (subject.kind) {
    case "song":
      return (
        <SongItems
          track={subject.track}
          onRemove={subject.onRemove}
          onRemoveFromPlaylist={subject.onRemoveFromPlaylist}
        />
      );
    case "collection":
      return <CollectionItems route={subject.route} card={subject.card} />;
    case "folder":
      return <FolderItems path={subject.path} />;
  }
}

/** Reports a failed action as a notice rather than letting it vanish. */
function reporting(x: Context, action: () => Promise<void>) {
  return () => {
    action().catch((error: unknown) => x.notify(errorMessage(error)));
  };
}

function FolderItems({ path }: { path: string }) {
  const x = useInteractions();
  return (
    <DropdownMenuItem onClick={reporting(x, () => libraryOpenFolder(path))}>
      <IconFolderOpen />
      Open in files
    </DropdownMenuItem>
  );
}

function SongItems({
  track,
  onRemove,
  onRemoveFromPlaylist,
}: {
  track: Track;
  onRemove?: (() => void) | undefined;
  onRemoveFromPlaylist?: (() => void) | undefined;
}) {
  const x = useInteractions();
  const videoId = videoIdFromTrackId(track.id);
  const albumId = track.albumId;
  const playable = isPlayable(track);
  // A local file has no radio, playlists or pages to go to, but has a file.
  return (
    <>
      {/* A greyed-out song cannot be queued, or seed a mix it would open. */}
      {videoId && playable && (
        <DropdownMenuItem onClick={() => x.play([track], track.id, { kind: "radio" })}>
          <IconBroadcast />
          Start radio
        </DropdownMenuItem>
      )}
      {videoId && (
        <DropdownMenuItem
          onClick={() =>
            x.createRadio([
              { kind: "song", videoId, title: track.title, thumbnails: track.thumbnails },
            ])
          }
        >
          <IconAdjustmentsHorizontal />
          Create a mix
        </DropdownMenuItem>
      )}
      {playable && (
        <>
          <DropdownMenuItem onClick={() => x.enqueue([track], "next")}>
            <IconPlayerTrackNext />
            Play next
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => x.enqueue([track], "last")}>
            <IconPlaylist />
            Add to queue
          </DropdownMenuItem>
        </>
      )}
      {onRemove && (
        <DropdownMenuItem onClick={onRemove}>
          <IconPlaylistX />
          Remove from queue
        </DropdownMenuItem>
      )}
      {videoId && x.signedIn && <SaveToPlaylist videoIds={() => Promise.resolve([videoId])} />}
      {onRemoveFromPlaylist && (
        <DropdownMenuItem onClick={onRemoveFromPlaylist}>
          <IconTrash />
          Remove from playlist
        </DropdownMenuItem>
      )}
      {videoId && <RatingItems videoId={videoId} />}
      {(albumId || linked(track.artists).length > 0) && <DropdownMenuSeparator />}
      {albumId && (
        <DropdownMenuItem onClick={() => x.open({ kind: "album", id: albumId })}>
          <IconDisc />
          Go to album
        </DropdownMenuItem>
      )}
      <GoToArtist artists={track.artists} />
      <ShareItem shared={videoId ? { kind: "song", videoId } : null} />
      <PinItem item={{ kind: "track", track }} />
      {sourceOf(track.id) === "local" && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={reporting(x, () => libraryReveal(track.id))}>
            <IconFolderSearch />
            Show in files
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

/**
 * "Share": the music.youtube.com link, in the system's share sheet or the
 * app's own dialog. Nothing for a local file or for Liked Music.
 */
function ShareItem({ shared }: { shared: Shared | null }) {
  const x = useInteractions();
  const url = shared && shareUrl(shared);
  if (!url) return null;
  return (
    <DropdownMenuItem onClick={() => x.share(url)}>
      <IconShare3 />
      Share
    </DropdownMenuItem>
  );
}

/** "Pin to Listen again", which Home shows first. Only for what YouTube offers it on. */
function PinItem({ item }: { item: TrackOrCard }) {
  const x = useInteractions();
  const pinned = x.pins.pinned(item);
  if (pinned === null) return null;
  return (
    <DropdownMenuItem
      onClick={reporting(x, async () => {
        await x.pins.setPinned(item, !pinned);
        if (pinned) x.notify("Unpinned");
        // The sidebar lists what opens a page, which a song doesn't.
        else x.notify(item.kind === "card" ? "Pinned to Home and the sidebar" : "Pinned to Home");
      })}
    >
      {pinned ? <IconPinnedOff /> : <IconPin />}
      {pinned ? "Unpin" : "Pin"}
    </DropdownMenuItem>
  );
}

/** Like and dislike, each undone by picking it again, as on the player bar. */
function RatingItems({ videoId }: { videoId: VideoId }) {
  const x = useInteractions();
  const rating = x.ratingOf(videoId);
  if (rating === null) return null;
  const liked = rating === "like";
  const disliked = rating === "dislike";
  return (
    <>
      <DropdownMenuItem onClick={() => x.rate(videoId, toggled(rating, "like"))}>
        {liked ? <IconThumbUpFilled /> : <IconThumbUp />}
        {liked ? "Remove from liked songs" : "Add to liked songs"}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => x.rate(videoId, toggled(rating, "dislike"))}>
        {disliked ? <IconThumbDownFilled /> : <IconThumbDown />}
        {disliked ? "Remove dislike" : "Dislike"}
      </DropdownMenuItem>
    </>
  );
}

/**
 * An album, playlist or artist. Its page loads when the menu opens, through
 * the same cache opening it would use, for its tracks and its saved state.
 */
function CollectionItems({ route, card }: { route: Route; card: BrowseCard | undefined }) {
  const x = useInteractions();
  const state = useBrowse(route);
  const page = state.status === "ready" ? state.page : null;
  const pinnable = card?.pin ? card : page && cardOf(page);

  /** Runs `action` once the page, every row included, is in. */
  const run = (action: (page: Page) => Promise<void> | void) => () => {
    void (async () => {
      try {
        await action(await settledPage(route));
      } catch (error) {
        x.notify(errorMessage(error));
      }
    })();
  };
  const queue = (at: "next" | "last") =>
    run(async (loaded) => {
      const { tracks } = await tracksOf(loaded);
      x.enqueue(tracks, at);
      x.notify(at === "next" ? "Playing next" : "Added to queue");
    });

  return (
    <>
      <DropdownMenuItem
        onClick={run(async (loaded) => {
          const { tracks, from } = await tracksOf(loaded);
          x.play(tracks, null, from);
        })}
      >
        <IconArrowsShuffle />
        Shuffle play
      </DropdownMenuItem>
      <DropdownMenuItem
        onClick={run(async (loaded) => {
          const mix = mixOf(loaded);
          if (!mix) throw new Error("YouTube Music has no mix for this");
          const tracks = await engine.mix(mix.playlistId, mix.videoId);
          const name = loaded.kind === "artist" ? loaded.page.name : loaded.page.title;
          if (tracks.length > 0) {
            x.play(tracks, tracks[0]!.id, {
              kind: "list",
              title: `${name} radio`,
              radio: mix.playlistId,
            });
          }
        })}
      >
        <IconBroadcast />
        Start radio
      </DropdownMenuItem>
      {route.kind === "artist" && (
        <DropdownMenuItem
          onClick={run((loaded) => {
            if (loaded.kind !== "artist") return;
            const artist = loaded.page;
            x.createRadio([
              {
                kind: "artist",
                channelId: route.id,
                name: artist.name,
                thumbnails: artist.avatar.length > 0 ? artist.avatar : artist.thumbnails,
              },
            ]);
          })}
        >
          <IconAdjustmentsHorizontal />
          Create a mix
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={queue("next")}>
        <IconPlayerTrackNext />
        Play next
      </DropdownMenuItem>
      <DropdownMenuItem onClick={queue("last")}>
        <IconPlaylist />
        Add to queue
      </DropdownMenuItem>
      {x.signedIn && <Membership route={route} page={page} run={run} />}
      {x.signedIn && route.kind !== "artist" && (
        <SaveToPlaylist
          videoIds={async () => videoIdsOf((await tracksOf(await settledPage(route))).tracks)}
        />
      )}
      <ShareItem shared={route} />
      {pinnable && <PinItem item={{ kind: "card", card: pinnable }} />}
      {x.signedIn && page?.kind === "playlist" && page.page.editable && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => x.editPlaylist(page.page)}>
            <IconPencil />
            Edit playlist
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => x.deletePlaylist(page.page)}>
            <IconTrash />
            Delete playlist
          </DropdownMenuItem>
        </>
      )}
      {page?.kind === "album" && linked(page.page.artists).length > 0 && (
        <>
          <DropdownMenuSeparator />
          <GoToArtist artists={page.page.artists} />
        </>
      )}
    </>
  );
}

/** "Save to library" on albums and playlists, "Subscribe" on artists. */
function Membership({
  route,
  page,
  run,
}: {
  route: Route;
  page: Page | null;
  run: (action: (page: Page) => Promise<void>) => () => void;
}) {
  const x = useInteractions();
  if (route.kind === "artist") {
    const subscribed = page?.kind === "artist" ? page.page.subscribed : undefined;
    if (subscribed === null) return null;
    return (
      <DropdownMenuItem
        disabled={subscribed === undefined}
        onClick={run(async () => {
          await engine.setSubscribed(route.id, !subscribed);
          patchPage(route, (p) =>
            p.kind === "artist" ? { ...p, page: { ...p.page, subscribed: !subscribed } } : p,
          );
          x.notify(subscribed ? "Unsubscribed" : "Subscribed");
        })}
      >
        {subscribed ? <IconUserMinus /> : <IconUserPlus />}
        {subscribed ? "Unsubscribe" : "Subscribe"}
      </DropdownMenuItem>
    );
  }

  const saved = page && page.kind !== "artist" ? page.page.saved : undefined;
  // Your own playlists, and anything YouTube does not say, cannot be saved.
  if (saved === null) return null;
  const id =
    page?.kind === "album"
      ? page.page.audioPlaylistId
      : page?.kind === "playlist"
        ? route.id
        : null;
  return (
    <DropdownMenuItem
      disabled={saved === undefined || id === null}
      onClick={run(async () => {
        if (id === null) return;
        await engine.setSaved(id, !saved);
        patchSaved(route, !saved);
        x.libraryChanged();
        x.notify(saved ? "Removed from library" : "Saved to library");
      })}
    >
      {saved ? <IconLibraryMinus /> : <IconLibraryPlus />}
      {saved ? "Remove from library" : "Save to library"}
    </DropdownMenuItem>
  );
}

/**
 * Your playlists, fetched when the submenu opens, with a search field on top.
 * The filter is ours (`filter={null}`) so "New playlist" stays visible while
 * the playlists narrow down.
 */
function SaveToPlaylist({ videoIds }: { videoIds: () => Promise<VideoId[]> }) {
  const [query, setQuery] = useState("");
  return (
    <DropdownMenuFilter filter={null} value={query} onValueChange={setQuery}>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <IconPlaylistAdd />
          Save to playlist
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          className="flex max-h-80 w-56 flex-col overflow-hidden"
          {...contained}
        >
          <DropdownMenuInput placeholder="Search playlists" aria-label="Search playlists" />
          <DropdownMenuList>
            <NewPlaylistItem videoIds={videoIds} />
            <DropdownMenuSeparator />
            <PlaylistTargets videoIds={videoIds} query={query} />
          </DropdownMenuList>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </DropdownMenuFilter>
  );
}

/**
 * The playlists a song can be saved to. The last answer for the song shows at
 * once when its menu opens again, and is fetched again behind it, since
 * playlists are made and edited elsewhere too.
 */
function playlistTargetsOptions(videoId: VideoId | null) {
  return queryOptions({
    queryKey: ["playlist-targets", videoId],
    queryFn: videoId === null ? skipToken : () => engine.playlistTargets(videoId),
    staleTime: 0,
  });
}

function PlaylistTargets({
  videoIds,
  query,
}: {
  videoIds: () => Promise<VideoId[]>;
  query: string;
}) {
  const x = useInteractions();
  const filter = useDropdownMenuFilter();
  const [songs, setSongs] = useState<{ ids: VideoId[] } | { error: string } | null>(null);
  // Once per opening: the submenu mounts this when it opens.
  const [load] = useState(() => videoIds);
  useEffect(() => {
    let live = true;
    load().then(
      (ids) => live && setSongs(ids.length > 0 ? { ids } : { error: "There are no songs to add" }),
      (error: unknown) => live && setSongs({ error: errorMessage(error) }),
    );
    return () => {
      live = false;
    };
  }, [load]);
  const first = songs !== null && "ids" in songs ? songs.ids[0]! : null;
  const list = useQuery(playlistTargetsOptions(first));

  if (songs !== null && "error" in songs) {
    return <DropdownMenuItem disabled>{songs.error}</DropdownMenuItem>;
  }
  // A failed refresh keeps the list already shown; the error shows only with none.
  if (list.isError && list.data === undefined) {
    const { error } = list;
    return <DropdownMenuItem disabled>{errorMessage(error)}</DropdownMenuItem>;
  }
  if (songs === null || list.data === undefined) {
    return (
      <DropdownMenuItem disabled>
        <Spinner />
        Loading playlists
      </DropdownMenuItem>
    );
  }
  const state = { ids: songs.ids, targets: list.data };
  if (state.targets.length === 0) {
    return <DropdownMenuItem disabled>You have no playlists yet</DropdownMenuItem>;
  }
  const needle = query.trim();
  const targets = state.targets.filter((target) => filter.contains(target.title, needle));
  if (targets.length === 0)
    return <DropdownMenuItem disabled>No matching playlists</DropdownMenuItem>;
  return targets.map((target) => (
    <DropdownMenuItem
      key={target.id}
      onClick={() => {
        engine.addToPlaylist(target.id, state.ids).then(
          () => {
            playlistChanged(target.id);
            void queryClient.invalidateQueries({ queryKey: ["playlist-targets"] });
            x.notify(`Saved to ${target.title}`);
          },
          (error: unknown) => x.notify(errorMessage(error)),
        );
      }}
    >
      <span className="truncate">{target.title}</span>
    </DropdownMenuItem>
  ));
}

function NewPlaylistItem({ videoIds }: { videoIds: () => Promise<VideoId[]> }) {
  const x = useInteractions();
  return (
    <DropdownMenuItem onClick={() => x.createPlaylist(videoIds)}>
      <IconPlus />
      New playlist
    </DropdownMenuItem>
  );
}

/** One item for a single artist; a submenu naming each when there are several. */
function GoToArtist({ artists }: { artists: readonly Artist[] }) {
  const x = useInteractions();
  const pages = linked(artists);
  if (pages.length === 0) return null;
  if (pages.length === 1) {
    return (
      <DropdownMenuItem onClick={() => x.open({ kind: "artist", id: pages[0]!.channelId })}>
        <IconUser />
        Go to artist
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <IconUser />
        Go to artist
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48" {...contained}>
        {pages.map((artist) => (
          <DropdownMenuItem
            key={artist.channelId}
            onClick={() => x.open({ kind: "artist", id: artist.channelId })}
          >
            <span className="truncate">{artist.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function linked(artists: readonly Artist[]): { name: string; channelId: string }[] {
  return artists.flatMap((a) => (a.channelId ? [{ name: a.name, channelId: a.channelId }] : []));
}

/**
 * What playing a collection queues, and where the queue keeps growing from.
 * An artist plays their top songs, the whole list when YouTube has one.
 */
async function tracksOf(page: Page): Promise<{ tracks: Track[]; from?: PlayFrom }> {
  switch (page.kind) {
    case "album":
      return { tracks: page.page.tracks, from: { kind: "list", title: page.page.title } };
    case "playlist": {
      const { id, title } = page.page;
      return { tracks: page.page.tracks, from: { kind: "playlist", id, title } };
    }
    case "artist": {
      const id = page.page.topSongsPlaylistId;
      const title = page.page.name;
      if (id === null) return { tracks: page.page.topSongs, from: { kind: "list", title } };
      const all = await settledPage({ kind: "playlist", id });
      return {
        tracks: all.kind === "playlist" ? all.page.tracks : page.page.topSongs,
        from: { kind: "playlist", id, title },
      };
    }
  }
}

/** A page as the card Home would show for it. */
function cardOf({ kind, page }: Page): BrowseCard {
  const artist = kind === "artist";
  return {
    kind,
    id: page.id,
    title: artist ? page.name : page.title,
    subtitle: artist ? null : page.subtitle,
    thumbnails: artist && page.avatar.length > 0 ? page.avatar : page.thumbnails,
    pin: page.pin,
  };
}

/** The radio behind "Start radio", as YouTube Music's own buttons name it. */
function mixOf(page: Page): { playlistId: string; videoId: string | null } | null {
  switch (page.kind) {
    case "album": {
      const id = page.page.audioPlaylistId;
      return id ? { playlistId: `RDAMPL${id}`, videoId: null } : null;
    }
    case "playlist":
      return { playlistId: `RDAMPL${page.page.id}`, videoId: null };
    case "artist":
      return page.page.mix;
  }
}

function videoIdsOf(tracks: readonly Track[]): VideoId[] {
  return tracks.flatMap((t) => {
    const id = videoIdFromTrackId(t.id);
    return id ? [id] : [];
  });
}
