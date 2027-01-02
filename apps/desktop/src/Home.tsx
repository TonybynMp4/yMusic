import type { ReactNode } from "react";
import { IconMusic, IconPlayerPauseFilled, IconPlayerPlayFilled } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import {
  isPlayable,
  type BrowseCard,
  type HomeShelf,
  type Track,
  type TrackOrCard,
} from "@ymusic/core";

import { Art } from "@/components/Art";
import { useCarousel, type Carousel } from "@/components/Carousel";
import { Chip } from "@/components/Chip";
import { Empty } from "@/components/Empty";
import { LoadMore } from "@/components/LoadMore";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Card, ShelfHeader, type BrowseActions } from "./Browse.tsx";
import { errorMessage } from "./errors.ts";
import { InteractionArea, InteractionButton, PinnedMark, type Subject } from "./Interactions.tsx";
import { PlaylistIcon, usePictures } from "./playlistIcon.tsx";
import { Byline, TrackList } from "./TrackList.tsx";
import { shelfOptions, type Route, type ShelfView } from "./useBrowse.ts";
import { useHome } from "./useHome.ts";
import { withAdded } from "./usePins.ts";

/**
 * YouTube Music's Home: a row of chips over its shelves, in its order, with
 * more shelves loading as you scroll.
 */
export function HomeView(props: {
  /** The signed-in account's name, null signed out. */
  account: string | null;
  /** Whether it is settled who is signed in. */
  ready: boolean;
  /** The selected chip's title, null for all of Home. */
  chip: string | null;
  onChip: (chip: string | null) => void;
  /** Just pinned, and not in what YouTube sent yet. */
  added: readonly TrackOrCard[];
  actions: BrowseActions;
}) {
  const { account, ready, actions } = props;
  const all = useHome(account, null, ready);
  // A chip the account's Home doesn't offer counts as none.
  const chip = all.chips.find((c) => c.title === props.chip) ?? null;
  const home = useHome(account, chip?.params ?? null, ready);

  let body: ReactNode;
  if (home.error !== null) {
    body = (
      <div className="flex flex-col items-center gap-1 px-8 py-24 text-center">
        <p className="text-sm">Could not load Home</p>
        <p className="text-xs text-muted-foreground">{home.error}</p>
        <Button variant="outline" size="sm" className="mt-3 rounded-full" onClick={home.retry}>
          Retry
        </Button>
      </div>
    );
  } else if (home.shelves === null) {
    body = <Loading />;
  } else if (home.shelves.length === 0 && !home.hasMore) {
    body = <Empty text="YouTube returned nothing for this page" />;
  } else {
    body = (
      <>
        {home.shelves.map((shelf, i) => (
          // By position too: two shelves can share a title.
          <ShelfRow
            key={`${i}:${shelf.title}`}
            shelf={chip ? shelf : { ...shelf, items: [...withAdded(shelf, props.added)] }}
            actions={actions}
          />
        ))}
        {home.moreFailed ? (
          <div className="flex items-center justify-center gap-3 py-4 text-xs text-muted-foreground">
            Couldn't load the rest of Home
            <Button variant="outline" size="sm" disabled={home.loadingMore} onClick={home.loadMore}>
              Retry
            </Button>
          </div>
        ) : (
          home.hasMore && (
            <LoadMore
              label="Loading more"
              // A refetch holds up the next page too, and reaching the end
              // has to count again once it is done.
              loading={home.loadingMore || home.refetching}
              onReach={home.loadMore}
            />
          )
        )}
      </>
    );
  }

  return (
    <>
      <h1 className="sr-only">Home</h1>
      {all.chips.length > 0 && (
        <div
          className="mb-4 flex flex-wrap gap-2 px-3 pt-1"
          role="toolbar"
          aria-label="Filter Home"
        >
          {all.chips.map((c) => (
            <Chip
              key={c.title}
              selected={c === chip}
              // Picking the selected chip again goes back to all of Home.
              onClick={() => props.onChip(c === chip ? null : c.title)}
            >
              {c.title}
            </Chip>
          ))}
        </div>
      )}
      {body}
    </>
  );
}

function ShelfRow({ shelf, actions }: { shelf: HomeShelf; actions: BrowseActions }) {
  const { more } = shelf;
  const row = useCarousel();
  const tracks = tracksOf(shelf.items);
  const first = tracks.find(isPlayable);
  let action: ReactNode = null;
  if (more) {
    action = (
      <Button
        variant="outline"
        size="sm"
        className="rounded-full"
        onClick={() =>
          actions.onOpen({
            kind: "shelf",
            id: more.browseId,
            params: more.params,
            title: shelf.title,
          })
        }
      >
        Show all
      </Button>
    );
  } else if (shelf.playAll && first) {
    action = (
      <Button
        variant="outline"
        size="sm"
        className="rounded-full"
        onClick={() => actions.onPlay(tracks, first.id, { kind: "list", title: shelf.title })}
      >
        Play all
      </Button>
    );
  }
  return (
    <section className="mb-8">
      <ShelfHeader title={shelf.title} strapline={shelf.strapline} action={action} carousel={row} />
      {shelf.layout === "songs" ? (
        <SongColumns tracks={tracks} actions={actions} carousel={row} />
      ) : (
        <div ref={row.ref} className="no-scrollbar flex gap-4 overflow-x-auto px-3">
          {shelf.items.map((item, i) => (
            <Item key={i} item={item} actions={actions} large={shelf.layout === "large"} />
          ))}
        </div>
      )}
    </section>
  );
}

function tracksOf(items: readonly TrackOrCard[]): Track[] {
  return items.flatMap((item) => (item.kind === "track" ? [item.track] : []));
}

/** Rows in each column of songs, as YouTube Music lays out Quick picks. */
const COLUMN_ROWS = 4;

/** Songs in columns that scroll sideways. Playing one starts its radio. */
function SongColumns({
  tracks,
  actions,
  carousel,
}: {
  tracks: Track[];
  actions: BrowseActions;
  carousel: Carousel;
}) {
  const columns = Array.from({ length: Math.ceil(tracks.length / COLUMN_ROWS) }, (_, i) =>
    tracks.slice(i * COLUMN_ROWS, (i + 1) * COLUMN_ROWS),
  );
  return (
    <div ref={carousel.ref} className="no-scrollbar flex gap-2 overflow-x-auto">
      {columns.map((column, i) => (
        <div key={i} className="w-88 max-w-[85%] shrink-0">
          <TrackList
            tracks={column}
            currentId={actions.currentId}
            playing={actions.playing}
            onToggle={actions.onToggle}
            onPlay={(id) => actions.onPlay(column, id, { kind: "radio" })}
            onOpen={actions.onOpen}
            hideDuration
          />
        </div>
      ))}
    </div>
  );
}

function Item(props: { item: TrackOrCard; actions: BrowseActions; large?: boolean }) {
  const { item, actions } = props;
  if (item.kind === "card") {
    return props.large ? (
      <LargeBrowseCard card={item.card} actions={actions} />
    ) : (
      <Card card={item.card} onOpen={actions.onOpen} />
    );
  }
  if (props.large) return <LargeTrackCard track={item.track} actions={actions} />;
  return <TrackCard track={item.track} actions={actions} />;
}

/**
 * A song or video among cards, as in Listen again. It plays and starts its
 * radio, where the other cards open a page. A video keeps its wide picture.
 */
function TrackCard({ track, actions }: { track: Track; actions: BrowseActions }) {
  const [cover] = track.thumbnails;
  const wide = cover !== undefined && cover.width > cover.height * 1.3;
  const subject = { kind: "song" as const, track };
  return (
    <InteractionArea
      subject={subject}
      className={cn("group relative shrink-0", wide ? "w-71" : "w-40")}
    >
      <PlayPicture
        track={track}
        actions={actions}
        width={wide ? 284 : 160}
        className="mb-2 h-40 w-full rounded-md"
      />
      <span className={cn("line-clamp-2 text-sm", !isPlayable(track) && "opacity-40")}>
        {track.title}
      </span>
      <span className="flex items-center gap-1">
        <PinnedMark item={{ kind: "track", track }} />
        <Byline track={track} onOpen={actions.onOpen} />
      </span>
      <InteractionButton
        subject={subject}
        className="absolute top-1 right-1 bg-black/50 text-white opacity-0 group-hover:opacity-100 hover:bg-black/70 hover:text-white focus-visible:opacity-100 data-popup-open:opacity-100"
      />
    </InteractionArea>
  );
}

/** A song with its title over a large picture, as in Your daily discover. */
function LargeTrackCard({ track, actions }: { track: Track; actions: BrowseActions }) {
  return (
    <LargeCard
      item={{ kind: "track", track }}
      subject={{ kind: "song", track }}
      title={track.title}
      byline={<Byline track={track} onOpen={actions.onOpen} className="text-sm text-white/75" />}
    >
      <PlayPicture track={track} actions={actions} width={288} className="size-full rounded-xl" />
    </LargeCard>
  );
}

/** The playlist that ends Your daily discover, to go with its large songs. */
function LargeBrowseCard({ card, actions }: { card: BrowseCard; actions: BrowseActions }) {
  const route: Route = { kind: card.kind, id: card.id };
  const pictures = usePictures(card.id, card.thumbnails);
  return (
    <LargeCard
      item={{ kind: "card", card }}
      subject={{ kind: "collection", route, card }}
      title={card.title}
      byline={
        card.subtitle && (
          <span className="block truncate text-sm text-white/75">{card.subtitle}</span>
        )
      }
    >
      <button
        type="button"
        aria-label={card.title}
        onClick={() => actions.onOpen(route)}
        className="block size-full overflow-hidden rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Art
          thumbnails={pictures}
          width={288}
          className="size-full"
          fallback={<PlaylistIcon id={card.id} size={32} stroke={1.5} />}
        />
      </button>
    </LargeCard>
  );
}

function LargeCard(props: {
  item: TrackOrCard;
  subject: Subject;
  title: string;
  byline: ReactNode;
  /** The picture, as a button filling the card. */
  children: ReactNode;
}) {
  return (
    <InteractionArea subject={props.subject} className="group relative size-72 shrink-0">
      {props.children}
      {/* Clicks fall through to the picture, except on the artist's link. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 rounded-t-xl bg-linear-to-b from-black/85 via-black/60 to-transparent p-4 pr-11 pb-12 text-white [&_[role=button]]:pointer-events-auto">
        <span className="line-clamp-2 text-base font-medium">{props.title}</span>
        <span className="flex items-center gap-1">
          <PinnedMark item={props.item} />
          {props.byline}
        </span>
      </div>
      <InteractionButton
        subject={props.subject}
        className="absolute top-2 right-2 bg-black/50 text-white opacity-0 group-hover:opacity-100 hover:bg-black/70 hover:text-white focus-visible:opacity-100 data-popup-open:opacity-100"
      />
    </InteractionArea>
  );
}

/** A song's picture, which plays it and its radio, or pauses it. */
function PlayPicture(props: {
  track: Track;
  actions: BrowseActions;
  /** In CSS pixels, to pick a sharp enough picture. */
  width: number;
  className: string;
}) {
  const { track, actions } = props;
  const isCurrent = track.id === actions.currentId;
  const pauses = isCurrent && actions.playing;
  const Icon = pauses ? IconPlayerPauseFilled : IconPlayerPlayFilled;
  // Faded and with nothing to play, as in a list of songs.
  const playable = isPlayable(track);
  return (
    <button
      type="button"
      aria-label={`${pauses ? "Pause" : "Play"} ${track.title}`}
      disabled={!playable && !isCurrent}
      onClick={() =>
        isCurrent ? actions.onToggle() : actions.onPlay([track], track.id, { kind: "radio" })
      }
      className={cn(
        "relative block overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
        props.className,
      )}
    >
      <Art
        thumbnails={track.thumbnails}
        width={props.width}
        className="size-full"
        fallback={<IconMusic size={32} stroke={1.5} />}
      />
      {(playable || isCurrent) && (
        <span
          className={cn(
            "absolute inset-0 flex items-center justify-center bg-black/50 text-white transition-opacity",
            !isCurrent && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
          )}
        >
          <Icon size={32} />
        </span>
      )}
    </button>
  );
}

/** Everything behind a shelf's Show all, as a grid. */
export function ShelfPage({ view, actions }: { view: ShelfView; actions: BrowseActions }) {
  const { data, error, isPending, refetch } = useQuery(shelfOptions(view));
  return (
    <div className="px-3 pt-2">
      <h1 className="mb-4 text-3xl font-bold tracking-tight">{view.title}</h1>
      {isPending ? (
        <CardSkeletons count={12} className="flex-wrap" />
      ) : error ? (
        <div className="flex flex-col items-center gap-1 px-8 py-24 text-center">
          <p className="text-sm">Could not open this page</p>
          <p className="text-xs text-muted-foreground">{errorMessage(error)}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3 rounded-full"
            onClick={() => void refetch()}
          >
            Retry
          </Button>
        </div>
      ) : data.length === 0 ? (
        <Empty text="YouTube returned nothing for this list" />
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-6">
          {data.map((item, i) => (
            <Item key={i} item={item} actions={actions} />
          ))}
        </div>
      )}
    </div>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-8 px-3 pt-1">
      {[0, 1, 2].map((shelf) => (
        <div key={shelf} className="flex flex-col gap-3">
          <Skeleton className="h-7 w-48" />
          <CardSkeletons count={8} className="overflow-hidden" />
        </div>
      ))}
    </div>
  );
}

function CardSkeletons({ count, className }: { count: number; className: string }) {
  return (
    <div className={cn("flex gap-4", className)}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="size-40 shrink-0" />
      ))}
    </div>
  );
}
