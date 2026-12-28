import type { ReactNode } from "react";
import {
  IconBroadcast,
  IconDeviceDesktop,
  IconFolder,
  IconFolderPlus,
  IconHome,
  IconLibrary,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPlaylistAdd,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import type { BrowseCard, Thumbnail } from "@ymusic/core";
import type { ScanReport } from "@ymusic/ipc";

import { Art } from "@/components/Art";
import { IconButton } from "@/components/IconButton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { plural } from "./format.ts";
import {
  InteractionArea,
  PinnedMark,
  useCreateRadio,
  useNewPlaylist,
  type Subject,
} from "./Interactions.tsx";
import { viewKey, type View } from "./useBrowse.ts";
import { folderName } from "./useLocalLibrary.ts";
import { sidebarCards } from "./libraryPlaylists.ts";
import { CardIcon, usePictures } from "./playlistIcon.tsx";

const HOME: View = { kind: "home", id: "" };
const LIBRARY: View = { kind: "library", id: "" };

interface Props {
  collapsed: boolean;
  /** Expanded, it floats over the content instead of pushing it aside, as
   * YouTube Music's guide does on a narrow window. The parent keeps the rail's
   * place. */
  overlay?: boolean;
  onToggleCollapsed: () => void;
  /** The key of the view showing, or null for search. */
  current: string | null;
  onSearch: () => void;
  onNavigate: (view: View) => void;
  /** YouTube Music playlists, Liked Music first. Empty when signed out. */
  playlists: readonly BrowseCard[];
  /** The account's Supermix, or null when there is none to show. */
  supermix: BrowseCard | null;
  /** Pinned albums, playlists, mixes and artists, in order. */
  pinned: readonly BrowseCard[];
  folders: readonly string[];
  /** Each folder's own cover image, by path. */
  covers: Readonly<Record<string, Thumbnail[]>>;
  localCount: number;
  report: ScanReport | null;
  loading: boolean;
  onAddFolder: () => void;
  onRemoveFolder: (path: string) => void;
  /** Fetches the playlists again and rescans the folders. */
  onRefresh: () => void;
}

/**
 * One library, whatever the source: YouTube Music playlists and local folders
 * in a single list, told apart by a subtitle rather than split into tabs. The
 * quick list: the Library page above it has everything, with chips and sorts.
 * Collapses to a rail of artwork and icons.
 */
export function Sidebar(props: Props) {
  const { collapsed } = props;
  const newPlaylist = useNewPlaylist();
  const createRadio = useCreateRadio();
  const { first, pinned, rest } = sidebarCards(props.playlists, props.supermix, props.pinned);
  const entries: Entry[] = [
    ...[...first, ...pinned].map(cardEntry),
    {
      view: { kind: "local", id: "" },
      title: "Local files",
      subtitle: plural(props.localCount, "song"),
      icon: <IconDeviceDesktop size={18} stroke={1.75} />,
    },
    ...rest.map(cardEntry),
    ...props.folders.map((path): Entry => ({
      view: { kind: "local", id: path },
      title: folderName(path),
      subtitle: "Folder",
      tooltip: path,
      icon: <IconFolder size={18} stroke={1.75} />,
      art: props.covers[path] && (
        <Art
          thumbnails={props.covers[path]}
          width={40}
          className="size-10 rounded"
          fallback={<IconFolder size={18} stroke={1.75} />}
        />
      ),
      onRemove: () => props.onRemoveFolder(path),
    })),
  ];

  const floating = props.overlay && !collapsed;
  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r bg-background transition-[width] duration-200",
        collapsed ? "w-16" : "w-64",
        floating && "absolute inset-y-0 left-0 shadow-xl",
      )}
    >
      <div className={cn("flex flex-col gap-1 p-2", collapsed && "items-center")}>
        <IconButton
          label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={props.onToggleCollapsed}
          size="icon"
          className={collapsed ? "" : "self-start"}
        >
          {collapsed ? (
            <IconLayoutSidebarLeftExpand size={18} stroke={1.75} />
          ) : (
            <IconLayoutSidebarLeftCollapse size={18} stroke={1.75} />
          )}
        </IconButton>
        <Item
          collapsed={collapsed}
          active={props.current === viewKey(HOME)}
          onClick={() => props.onNavigate(HOME)}
          title="Home"
          art={<IconHome size={18} stroke={1.75} />}
          plain
        />
        <Item
          collapsed={collapsed}
          active={props.current === null}
          onClick={props.onSearch}
          title="Search"
          art={<IconSearch size={18} stroke={1.75} />}
          plain
        />
        <Item
          collapsed={collapsed}
          active={props.current === viewKey(LIBRARY)}
          onClick={() => props.onNavigate(LIBRARY)}
          title="Library"
          art={<IconLibrary size={18} stroke={1.75} />}
          plain
        />
      </div>

      {!collapsed && (
        <div className="flex items-center justify-between px-4 pt-2 pb-1">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Library
          </h2>
          <div className="flex items-center">
            <IconButton label="Add music folder" onClick={props.onAddFolder}>
              <IconFolderPlus size={15} />
            </IconButton>
            {newPlaylist && (
              <IconButton label="New playlist" onClick={newPlaylist}>
                <IconPlaylistAdd size={15} />
              </IconButton>
            )}
            <IconButton label="Create a mix" onClick={createRadio}>
              <IconBroadcast size={15} />
            </IconButton>
            <IconButton label="Refresh library" onClick={props.onRefresh} disabled={props.loading}>
              {props.loading ? <Spinner size={15} /> : <IconRefresh size={15} />}
            </IconButton>
          </div>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <ul className={cn("flex flex-col gap-0.5 px-2 pb-2", collapsed && "items-center")}>
          {entries.map((entry) => (
            <InteractionArea
              key={viewKey(entry.view)}
              subject={subjectOf(entry)}
              render={<li />}
              className="group relative"
            >
              <Item
                collapsed={collapsed}
                active={props.current === viewKey(entry.view)}
                onClick={() => props.onNavigate(entry.view)}
                title={entry.title}
                subtitle={entry.subtitle}
                tooltip={entry.tooltip}
                art={entry.art ?? entry.icon}
                mark={entry.card && <PinnedMark item={{ kind: "card", card: entry.card }} />}
                round={entry.card?.kind === "artist"}
              />
              {entry.onRemove && !collapsed && (
                <IconButton
                  label="Remove from library (the files are not deleted)"
                  onClick={entry.onRemove}
                  size="icon-xs"
                  className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <IconX size={14} stroke={2} />
                </IconButton>
              )}
            </InteractionArea>
          ))}
        </ul>
      </ScrollArea>

      {props.report && !collapsed && <ScanSummary report={props.report} />}
    </aside>
  );
}

interface Entry {
  view: View;
  /** What YouTube lists it as, when it is one of the account's. */
  card?: BrowseCard;
  title: string;
  subtitle: string;
  tooltip?: string;
  icon?: ReactNode;
  art?: ReactNode;
  onRemove?: () => void;
}

/** What a card with no line of its own says it is. */
const KINDS = { album: "Album", playlist: "Playlist", artist: "Artist" };

function cardEntry(card: BrowseCard): Entry {
  return {
    view: { kind: card.kind, id: card.id },
    card,
    title: card.title,
    // YouTube's own subtitle (owner, song count). Folders say "Folder", so
    // naming the source here would only push those details out of view.
    subtitle: card.subtitle || KINDS[card.kind],
    art: <CardArt card={card} />,
  };
}

function CardArt({ card }: { card: BrowseCard }) {
  return (
    <Art
      thumbnails={usePictures(card.id, card.thumbnails)}
      width={40}
      className={cn("size-10", card.kind === "artist" ? "rounded-full" : "rounded")}
      fallback={<CardIcon card={card} size={18} stroke={1.75} />}
    />
  );
}

/**
 * A row in the list: artwork or an icon, then the title over its subtitle.
 * Collapsed, only the artwork shows, and the title moves to a tooltip.
 */
function Item(props: {
  collapsed: boolean;
  active: boolean;
  onClick: () => void;
  title: string;
  subtitle?: string | undefined;
  tooltip?: string | undefined;
  art: ReactNode;
  /** Before the subtitle. */
  mark?: ReactNode;
  /** An artist's picture. */
  round?: boolean;
  /** A navigation row: icon without a tile behind it, and no subtitle. */
  plain?: boolean;
}) {
  const button = (
    <button
      type="button"
      onClick={props.onClick}
      aria-label={props.collapsed ? props.title : undefined}
      aria-current={props.active ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-3 rounded-lg p-1 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60",
        props.active && "bg-accent",
        props.collapsed && "w-auto",
        props.plain && !props.collapsed && "px-2",
      )}
      title={props.collapsed ? undefined : props.tooltip}
    >
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center overflow-hidden text-muted-foreground",
          props.round ? "rounded-full" : "rounded",
          !props.plain && "bg-secondary",
          props.plain && !props.collapsed && "size-6",
        )}
      >
        {props.art}
      </span>
      {!props.collapsed && (
        <span className="min-w-0 flex-1 pr-6">
          <span className="block truncate text-sm">{props.title}</span>
          {props.subtitle && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              {props.mark}
              <span className="truncate">{props.subtitle}</span>
            </span>
          )}
        </span>
      )}
    </button>
  );
  if (!props.collapsed) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="right">{props.tooltip ?? props.title}</TooltipContent>
    </Tooltip>
  );
}

export function ScanSummary({ report }: { report: ScanReport }) {
  const { added, updated, removed, unchanged, failed, unreadableFolders } = report;
  return (
    <div className="border-t px-4 py-2 text-[11px] text-muted-foreground">
      <p>
        {added} added · {updated} updated · {removed} removed · {unchanged} unchanged
      </p>
      {unreadableFolders.map(({ path, reason }) => (
        <p key={path} className="mt-1 text-amber-500" title={`${path}: ${reason}`}>
          Couldn't open {folderName(path)}. Its songs were kept.
        </p>
      ))}
      {failed.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-amber-500">
            {plural(failed.length, "file")} could not be read
          </summary>
          <ul className="mt-1 space-y-1">
            {failed.slice(0, 10).map((failure) => (
              <li
                key={failure.path}
                className="truncate"
                title={`${failure.path}: ${failure.reason}`}
              >
                {failure.path.split(/[\\/]/).pop()}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** A folder opens in the file manager; "Local files" is every folder, so has no menu. */
function subjectOf({ view, card }: Entry): Subject | null {
  if (
    view.kind === "home" ||
    view.kind === "shelf" ||
    view.kind === "settings" ||
    view.kind === "library" ||
    view.kind === "recap" ||
    view.kind === "discography" ||
    view.kind === "artist-library"
  ) {
    return null;
  }
  if (view.kind !== "local") return { kind: "collection", route: view, ...(card && { card }) };
  return view.id ? { kind: "folder", path: view.id } : null;
}
