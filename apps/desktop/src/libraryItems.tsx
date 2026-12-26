import type { ReactNode } from "react";
import {
  IconDeviceDesktop,
  IconDisc,
  IconFolder,
  IconHeart,
  IconPlaylist,
  IconUser,
} from "@tabler/icons-react";
import type { BrowseCard, Thumbnail, Track } from "@ymusic/core";
import type { LocalTrack } from "@ymusic/ipc";

import { formatTotal } from "./format.ts";
import type { Subject } from "./Interactions.tsx";
import { LIKED_MUSIC } from "./libraryPlaylists.ts";
import type { Sort } from "./libraryPrefs.ts";
import { viewKey, type View } from "./useBrowse.ts";
import { folderName, tracksIn } from "./useLocalLibrary.ts";

/** One thing on the page, whatever its kind. */
export interface Item {
  /** Its view's key, which is also its key in the recently played record. */
  key: string;
  view: View;
  title: string;
  subtitle: string | null;
  thumbnails: readonly Thumbnail[];
  round: boolean;
  icon: ReactNode;
  subject: Subject | null;
  /** When a local item was last added to; YouTube's lists keep its own order. */
  added: number;
}

export function cardItem(card: BrowseCard): Item {
  const view: View = { kind: card.kind, id: card.id };
  const liked = card.kind === "playlist" && card.id === LIKED_MUSIC;
  return {
    key: viewKey(view),
    view,
    title: card.title,
    subtitle: card.subtitle,
    thumbnails: card.thumbnails,
    round: card.kind === "artist",
    icon: liked ? (
      <IconHeart size={32} stroke={1.5} />
    ) : card.kind === "artist" ? (
      <IconUser size={32} stroke={1.5} />
    ) : card.kind === "album" ? (
      <IconDisc size={32} stroke={1.5} />
    ) : (
      <IconPlaylist size={32} stroke={1.5} />
    ),
    subject: { kind: "collection", route: { kind: card.kind, id: card.id } },
    added: 0,
  };
}

/** Every local file first, then each folder, with its own cover image when it has one. */
export function localItems(
  all: readonly LocalTrack[],
  folders: readonly string[],
  covers: Readonly<Record<string, Thumbnail[]>>,
): Item[] {
  const newest = (tracks: readonly LocalTrack[]) =>
    tracks.reduce((latest, track) => Math.max(latest, track.addedAt), 0);
  return [
    {
      key: "local:",
      view: { kind: "local", id: "" },
      title: "All local files",
      subtitle: details(all),
      thumbnails: [],
      round: false,
      icon: <IconDeviceDesktop size={32} stroke={1.5} />,
      subject: null,
      added: newest(all),
    },
    ...folders.map((path): Item => {
      const tracks = tracksIn(all, path);
      return {
        key: `local:${path}`,
        view: { kind: "local", id: path },
        title: folderName(path),
        subtitle: `Folder • ${details(tracks)}`,
        thumbnails: covers[path] ?? [],
        round: false,
        icon: <IconFolder size={32} stroke={1.5} />,
        subject: { kind: "folder", path },
        added: newest(tracks),
      };
    }),
  ];
}

function details(tracks: readonly Track[]): string {
  const count = `${tracks.length} song${tracks.length === 1 ? "" : "s"}`;
  const length = tracks.reduce((sum, track) => sum + (track.durationMs ?? 0), 0);
  return length > 0 ? `${count} • ${formatTotal(length)}` : count;
}

const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * Local files in the order asked for. Recently played is this device's
 * record; what has not played here follows, newest added first. `pinned`
 * items stay in front.
 */
export function sortItems<T extends { key: string; title: string; added: number }>(
  items: readonly T[],
  sort: Sort,
  played: Readonly<Record<string, number>>,
  pinned: (item: T) => boolean = () => false,
): T[] {
  const compare = comparer(sort, played);
  return [...items].sort((a, b) => Number(pinned(b)) - Number(pinned(a)) || compare(a, b));
}

function comparer(
  sort: Sort,
  played: Readonly<Record<string, number>>,
): (a: { key: string; title: string; added: number }, b: typeof a) => number {
  const added = (a: { added: number }, b: { added: number }) => b.added - a.added;
  if (sort === "title") return (a, b) => byTitle.compare(a.title, b.title) || added(a, b);
  if (sort === "played")
    return (a, b) => (played[b.key] ?? 0) - (played[a.key] ?? 0) || added(a, b);
  return added;
}
