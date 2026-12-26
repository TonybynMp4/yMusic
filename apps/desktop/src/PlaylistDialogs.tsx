import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconCrop, IconPhoto, IconPhotoEdit, IconPlaylist, IconTrash } from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import type { PlaylistPage, PlaylistPrivacy, VideoId } from "@ymusic/core";

import { Art } from "@/components/Art";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  centredCrop,
  closePicked,
  cropCover,
  isCustomCover,
  openImage,
  type Cover,
  type Crop,
  type Picked,
} from "./cover.ts";
import { CoverCropper } from "./CoverCropper.tsx";
import { engine } from "./engine.ts";
import { errorMessage } from "./errors.ts";
import { useInteractions } from "./interactionsContext.ts";
import { newPlaylistRoute, patchPage, refreshPage, type Route } from "./useBrowse.ts";

/** Who can see a playlist, as the header and the playlist dialogs name it. */
export const PRIVACY_LABELS: Record<PlaylistPrivacy, string> = {
  PRIVATE: "Private",
  UNLISTED: "Unlisted",
  PUBLIC: "Public",
};

const PRIVACY = (Object.keys(PRIVACY_LABELS) as PlaylistPrivacy[]).map((value) => ({
  value,
  label: PRIVACY_LABELS[value],
}));

/** YouTube Music's "New playlist" dialog: a title, a description and who can see it. */
export function NewPlaylistDialog({
  songs,
  onClose,
}: {
  songs: (() => Promise<VideoId[]>) | null;
  onClose: () => void;
}) {
  const x = useInteractions();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState<PlaylistPrivacy>("PRIVATE");
  const creating = useMutation({
    mutationFn: async (load: () => Promise<VideoId[]>) => {
      const name = title.trim();
      const ids = await load();
      const id = await engine.createPlaylist(
        { title: name, description: description.trim(), privacy },
        ids,
      );
      return { id, name, count: ids.length };
    },
    onSuccess: ({ id, name, count }) => {
      x.playlistCreated({ kind: "playlist", id, title: name, subtitle: null, thumbnails: [] });
      x.notify(count > 0 ? `Saved to ${name}` : `Created ${name}`);
      onClose();
      reset();
      // A new playlist opens, so you land on it. Adding songs to one later does not.
      x.open(newPlaylistRoute(id, count));
    },
  });
  const busy = creating.isPending;
  const error = creating.error?.message ?? null;

  const reset = () => {
    setTitle("");
    setDescription("");
    setPrivacy("PRIVATE");
    creating.reset();
  };
  const create = () => {
    if (!songs || title.trim().length === 0) return;
    creating.mutate(songs);
  };

  return (
    <Dialog
      open={songs !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
          reset();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New playlist</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            create();
          }}
        >
          <PlaylistFields
            title={title}
            onTitle={setTitle}
            description={description}
            onDescription={setDescription}
            privacy={privacy}
            onPrivacy={setPrivacy}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={busy || title.trim().length === 0}>
              {busy && <Spinner />}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A playlist's title, description and who can see it, as both playlist dialogs ask. */
function PlaylistFields(props: {
  title: string;
  onTitle: (title: string) => void;
  description: string;
  onDescription: (description: string) => void;
  privacy: PlaylistPrivacy;
  onPrivacy: (privacy: PlaylistPrivacy) => void;
}) {
  return (
    <>
      <Input
        autoFocus
        aria-label="Title"
        placeholder="Title"
        value={props.title}
        maxLength={150}
        onChange={(event) => props.onTitle(event.target.value)}
      />
      <textarea
        aria-label="Description"
        placeholder="Description"
        value={props.description}
        maxLength={5000}
        rows={3}
        onChange={(event) => props.onDescription(event.target.value)}
        className="w-full resize-none rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
      />
      <div role="radiogroup" aria-label="Privacy" className="flex gap-2">
        {PRIVACY.map((option) => (
          <Button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={props.privacy === option.value}
            variant={props.privacy === option.value ? "secondary" : "ghost"}
            size="sm"
            className="rounded-full"
            onClick={() => props.onPrivacy(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </>
  );
}

type PlaylistEdit = Parameters<typeof engine.editPlaylist>[1];

/**
 * YouTube Music's "Edit playlist" dialog, the "New playlist" one filled in.
 * Only what changed is sent.
 */
export function EditPlaylistDialog({
  page,
  onClose,
}: {
  page: PlaylistPage | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={page !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Wider while cropping, for a larger view of the image. */}
      <DialogContent className="has-data-[slot=cover-cropper]:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit playlist</DialogTitle>
        </DialogHeader>
        {/* Keyed, so each opening starts from the playlist as it is. */}
        {page && <EditPlaylistForm key={page.id} page={page} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

/** A cropped image, with what it was cropped from so it can be cropped again. */
type Cropped = Cover & { source: { file: File; crop: Crop } };
/**
 * What the form will make the cover: a new image, the one YouTube makes from
 * the songs, or (null) the cover as it is.
 */
type CoverChange = Cropped | "default" | null;

/**
 * The cover, with YouTube Music's edit button over it: a menu to pick a new
 * image or, when the cover is one someone uploaded, to go back to YouTube's.
 */
function CoverPicker(props: {
  page: PlaylistPage;
  cover: CoverChange;
  disabled: boolean;
  onPick: (file: File) => void;
  onRecrop: () => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { cover } = props;
  const custom = cover === null ? isCustomCover(props.page.thumbnails) : cover !== "default";
  return (
    <div className="relative size-32 self-center">
      {cover !== null && cover !== "default" ? (
        <img src={cover.url} alt="" className="size-32 rounded-lg object-cover" />
      ) : (
        // YouTube's own cover is only known once it is back, so until then the
        // placeholder stands in for it.
        <Art
          thumbnails={cover === "default" ? [] : props.page.thumbnails}
          width={128}
          lazy={false}
          className="size-32 rounded-lg"
          fallback={<IconPlaylist size={48} stroke={1.25} />}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={props.disabled}
          render={
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              aria-label="Edit cover"
              title="Edit cover"
              className="absolute right-1.5 bottom-1.5 rounded-full shadow"
            />
          }
        >
          <IconPhotoEdit />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max">
          <DropdownMenuItem onClick={() => input.current?.click()}>
            <IconPhoto />
            Choose from library
          </DropdownMenuItem>
          {cover !== null && cover !== "default" && (
            <DropdownMenuItem onClick={props.onRecrop}>
              <IconCrop />
              Adjust crop
            </DropdownMenuItem>
          )}
          {custom && (
            <DropdownMenuItem onClick={props.onRemove}>
              <IconTrash />
              Remove custom image
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared, so picking the same file again still reports a change.
          event.target.value = "";
          if (file) props.onPick(file);
        }}
      />
    </div>
  );
}

/** Left and right move focus along a row of buttons. */
function arrowBetweenButtons(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step) return;
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const at = buttons.indexOf(event.target as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  buttons[(at + step + buttons.length) % buttons.length]?.focus();
}

function EditPlaylistForm({ page, onClose }: { page: PlaylistPage; onClose: () => void }) {
  const x = useInteractions();
  const [title, setTitle] = useState(page.title);
  const [description, setDescription] = useState(page.description ?? "");
  // YouTube names the privacy on your playlists, but should it not, the form
  // starts at Private and sends it only if you pick another.
  const startPrivacy = page.privacy ?? "PRIVATE";
  const [privacy, setPrivacy] = useState<PlaylistPrivacy>(startPrivacy);
  const [cover, setCover] = useState<CoverChange>(null);
  // A picked image while its crop is placed, before it becomes `cover`.
  // `initial` is where a cover cropped again was left.
  const [cropping, setCropping] = useState<{ picked: Picked; crop: Crop; initial?: Crop } | null>(
    null,
  );
  // An image that could not be opened or cropped. A failed save is `saving`'s.
  const [imageError, setImageError] = useState<string | null>(null);

  useEffect(() => {
    if (cover && cover !== "default") return () => URL.revokeObjectURL(cover.url);
  }, [cover]);
  const picked = cropping?.picked;
  useEffect(() => {
    if (picked) return () => closePicked(picked);
  }, [picked]);

  const pick = async (file: File) => {
    clearError();
    try {
      const image = await openImage(file);
      setCropping({ picked: image, crop: centredCrop(image.width, image.height) });
    } catch (e) {
      setImageError(errorMessage(e));
    }
  };

  const recrop = async () => {
    if (cover === null || cover === "default") return;
    clearError();
    try {
      const image = await openImage(cover.source.file);
      setCropping({ picked: image, crop: cover.source.crop, initial: cover.source.crop });
    } catch (e) {
      setImageError(errorMessage(e));
    }
  };

  // Set while a crop is drawn, so Done pressed again in the meantime does nothing.
  const drawing = useRef(false);
  const crop = async () => {
    if (!cropping || drawing.current) return;
    drawing.current = true;
    const { picked: from, crop: area } = cropping;
    try {
      setCover({ ...(await cropCover(from, area)), source: { file: from.file, crop: area } });
    } catch (e) {
      setImageError(errorMessage(e));
    }
    drawing.current = false;
    setCropping(null);
  };

  const saving = useMutation({
    mutationFn: async ({
      name,
      text,
      details,
    }: {
      name: string;
      text: string;
      details: PlaylistEdit;
    }) => {
      const route: Route = { kind: "playlist", id: page.id };
      let stale = false;
      try {
        // Sent apart from the rest, as YouTube Music does, and first: once it
        // is set, a failure below leaves it out of a second try.
        if (cover) {
          const thumbnails =
            cover === "default"
              ? await engine.removePlaylistCover(page.id)
              : await engine.setPlaylistCover(page.id, cover.image);
          setCover(null);
          // Without the new art in the reply, the page is fetched once the rest is sent.
          stale = thumbnails.length === 0;
          if (!stale)
            patchPage(route, (p) =>
              p.kind === "playlist" ? { ...p, page: { ...p.page, thumbnails } } : p,
            );
          x.libraryChanged();
        }
        await engine.editPlaylist(page.id, details);
        patchPage(route, (p) =>
          p.kind === "playlist"
            ? {
                ...p,
                page: {
                  ...p.page,
                  title: name,
                  description: text || null,
                  privacy: details.privacy ?? p.page.privacy,
                },
              }
            : p,
        );
        if (details.title !== undefined) x.libraryChanged();
      } finally {
        if (stale) refreshPage(route);
      }
    },
    onSuccess: () => {
      x.notify("Playlist saved");
      onClose();
    },
  });
  const busy = saving.isPending;
  const error = imageError ?? saving.error?.message ?? null;
  const clearError = () => {
    setImageError(null);
    saving.reset();
  };

  const save = () => {
    const name = title.trim();
    if (name.length === 0) return;
    const text = description.trim();
    const details: PlaylistEdit = {
      ...(name !== page.title && { title: name }),
      ...(text !== (page.description ?? "") && { description: text }),
      ...(privacy !== startPrivacy && { privacy }),
    };
    if (Object.keys(details).length === 0 && !cover) return onClose();
    clearError();
    saving.mutate({ name, text, details });
  };

  if (cropping) {
    return (
      <div className="flex flex-col gap-3">
        <CoverCropper
          picked={cropping.picked}
          initial={cropping.initial}
          onDone={() => void crop()}
          onCrop={(next) => setCropping((now) => now && { ...now, crop: next })}
        />
        <DialogFooter onKeyDown={arrowBetweenButtons}>
          <Button type="button" variant="ghost" onClick={() => setCropping(null)}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void crop()}>
            Done
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <CoverPicker
        page={page}
        cover={cover}
        disabled={busy}
        onPick={(file) => void pick(file)}
        onRecrop={() => void recrop()}
        // A new image not yet saved is only dropped; a saved one is removed on save.
        onRemove={() => setCover(isCustomCover(page.thumbnails) ? "default" : null)}
      />
      <PlaylistFields
        title={title}
        onTitle={setTitle}
        description={description}
        onDescription={setDescription}
        privacy={privacy}
        onPrivacy={setPrivacy}
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={busy || title.trim().length === 0}>
          {busy && <Spinner />}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Asks first, as YouTube Music does: a deleted playlist cannot be brought back. */
export function DeletePlaylistDialog({
  page,
  onClose,
}: {
  page: PlaylistPage | null;
  onClose: () => void;
}) {
  const x = useInteractions();
  const deleting = useMutation({
    mutationFn: (doomed: PlaylistPage) => engine.deletePlaylist(doomed.id),
    onSuccess: (_, doomed) => {
      onClose();
      x.playlistDeleted(doomed.id, doomed.title);
    },
  });
  const busy = deleting.isPending;
  const error = deleting.error?.message ?? null;
  return (
    <Dialog
      open={page !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose();
          deleting.reset();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete playlist?</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {page?.title} will be deleted from your library. This cannot be undone.
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" disabled={busy} />}>
            Cancel
          </DialogClose>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => page && deleting.mutate(page)}
          >
            {busy && <Spinner />}
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
