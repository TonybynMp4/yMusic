import type { PlaylistPrivacy, Thumbnail } from "@ymusic/core";
import type { Innertube } from "youtubei.js";

import { countsFrom } from "./browse.ts";
import { toThumbnails, type RawThumbnail } from "./thumbnails.ts";

/**
 * Changes to your own playlists, sent as YouTube Music's web player sends
 * them: every edit is a list of actions to `browse/edit_playlist`, and
 * deleting is `playlist/delete`. Both go through the YouTube Music client,
 * as rating does: youtubei.js's playlist manager sends the plain web client,
 * and a session cookie on a client it did not come from is the mismatch
 * YouTube flags.
 */

/** What the edit form changes. Anything left out stays as it is. */
export interface PlaylistDetails {
  title?: string;
  description?: string;
  privacy?: PlaylistPrivacy;
}

/** A row to remove: the song, and its id within the playlist. */
export interface PlaylistItem {
  videoId: string;
  itemId: string;
}

type EditAction = Record<string, unknown>;

export function detailsActions(details: PlaylistDetails): EditAction[] {
  const actions: EditAction[] = [];
  if (details.title !== undefined) {
    actions.push({ action: "ACTION_SET_PLAYLIST_NAME", playlistName: details.title });
  }
  if (details.description !== undefined) {
    actions.push({
      action: "ACTION_SET_PLAYLIST_DESCRIPTION",
      playlistDescription: details.description,
    });
  }
  if (details.privacy !== undefined) {
    actions.push({ action: "ACTION_SET_PLAYLIST_PRIVACY", playlistPrivacy: details.privacy });
  }
  return actions;
}

/** What adding songs did, for changing a copy of the playlist without fetching it. */
export interface AddedToPlaylist {
  /** The new rows, in playlist order. Empty when YouTube did not name every one. */
  items: PlaylistItem[];
  /**
   * The song the playlist now opens on. It tells whether the rows went to the
   * end or, as a setting of the playlist has it, the top: nothing else in the
   * answer does.
   */
  first: string | null;
  /**
   * How many songs the playlist now holds, to tell whether a copy of it has
   * them all. Right at once, unlike a playlist fetched just after an edit.
   */
  count: number | null;
  /** The cover, which YouTube makes from the songs unless one was uploaded. */
  thumbnails: Thumbnail[];
}

/**
 * `DEDUPE_OPTION_SKIP` skips YouTube's duplicate check, not the duplicates: it
 * is what the web player's "Add anyway" sends. Without it, one song already
 * there refuses the whole edit.
 */
export function addActions(videoIds: readonly string[]): EditAction[] {
  return videoIds.map((videoId) => ({
    action: "ACTION_ADD_VIDEO",
    addedVideoId: videoId,
    dedupeOption: "DEDUPE_OPTION_SKIP",
  }));
}

export function removeActions(items: readonly PlaylistItem[]): EditAction[] {
  return items.map((item) => ({
    action: "ACTION_REMOVE_VIDEO",
    setVideoId: item.itemId,
    removedVideoId: item.videoId,
  }));
}

/**
 * Puts the row `itemId` right before `beforeItemId`, or last when that is
 * null. YouTube Music's own drag sends the row that ends up after it.
 */
export function moveAction(itemId: string, beforeItemId: string | null): EditAction {
  return beforeItemId === null
    ? { action: "ACTION_MOVE_VIDEO_BEFORE", setVideoId: itemId }
    : {
        action: "ACTION_MOVE_VIDEO_BEFORE",
        setVideoId: itemId,
        movedSetVideoIdSuccessor: beforeItemId,
      };
}

export async function editPlaylist(
  youtube: Innertube,
  playlistId: string,
  actions: readonly EditAction[],
): Promise<unknown> {
  if (actions.length === 0) return undefined;
  const response = await youtube.actions.execute("/browse/edit_playlist", {
    playlistId,
    actions: [...actions],
    client: "YTMUSIC",
  });
  const status = (response.data as { status?: unknown } | undefined)?.status;
  if (status !== "STATUS_SUCCEEDED") throw new Error("YouTube did not change the playlist");
  return response.data;
}

export async function deletePlaylist(youtube: Innertube, playlistId: string): Promise<void> {
  await youtube.actions.execute("/playlist/delete", { playlistId, client: "YTMUSIC" });
}

/**
 * Where the web player sends a new cover. A Google resumable upload: one
 * request announces the size and is answered with the URL to send the bytes
 * to, the second sends them all and is answered with the id of the stored
 * image. youtubei.js signs it as it signs InnerTube calls, since this is the
 * same session.
 */
const COVER_UPLOAD_URL =
  "https://music.youtube.com/playlist_image_upload/playlist_custom_thumbnail";

export async function uploadCover(
  youtube: Innertube,
  image: Uint8Array<ArrayBuffer>,
): Promise<string> {
  // A URL rather than a string: youtubei.js joins a string onto InnerTube's own address.
  const start = await youtube.session.http.fetch(new URL(COVER_UPLOAD_URL), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(image.byteLength),
      "X-Goog-Upload-Protocol": "resumable",
    },
  });
  const target = start.headers.get("x-goog-upload-url");
  if (!target) throw new Error("YouTube did not accept the cover");
  const upload = await youtube.session.http.fetch(new URL(target), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      "X-Goog-Upload-Command": "upload, finalize",
      "X-Goog-Upload-Offset": "0",
    },
    body: image,
  });
  const { encryptedBlobId } = (await upload.json()) as {
    encryptedBlobId?: unknown;
  };
  if (typeof encryptedBlobId !== "string") throw new Error("YouTube did not accept the cover");
  return encryptedBlobId;
}

/** Makes the uploaded image `blobId` the playlist's cover. */
export function coverAction(blobId: string): EditAction {
  return {
    action: "ACTION_SET_CUSTOM_THUMBNAIL",
    addedCustomThumbnail: {
      imageKey: {
        type: "PLAYLIST_IMAGE_TYPE_CUSTOM_THUMBNAIL",
        name: "studio_square_thumbnail",
      },
      playlistScottyEncryptedBlobId: blobId,
    },
  };
}

/** Puts back the cover YouTube makes from the playlist's songs. */
export function removeCoverAction(): EditAction {
  return {
    action: "ACTION_REMOVE_CUSTOM_THUMBNAIL",
    deletedCustomThumbnail: {
      type: "PLAYLIST_IMAGE_TYPE_CUSTOM_THUMBNAIL",
      name: "studio_square_thumbnail",
    },
  };
}

/** The cover in the header an edit answers with, as YouTube now serves it. */
export function coverOf(response: unknown): Thumbnail[] {
  return toThumbnails(headerOf(response)?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails);
}

/** Reads the answer to adding `asked` songs. */
export function addedFrom(response: unknown, asked: number): AddedToPlaylist {
  const answer = response as EditResponse | undefined;
  const items = (answer?.playlistEditResults ?? []).flatMap((result) => {
    const { videoId, setVideoId } = result.playlistEditVideoAddedResultData ?? {};
    return videoId && setVideoId ? [{ videoId, itemId: setVideoId }] : [];
  });
  return {
    items: items.length === asked ? items : [],
    first: firstSong(answer),
    count: countsFrom(
      headerOf(response)
        ?.secondSubtitle?.runs?.map((run) => run.text ?? "")
        .join("") ?? null,
    ).tracks,
    thumbnails: coverOf(response),
  };
}

/** The header's Play button starts the first song, through a command kept beside the header. */
function firstSong(answer: EditResponse | undefined): string | null {
  const key = headerOf(answer)?.buttons?.find((button) => button.musicPlayButtonRenderer)
    ?.musicPlayButtonRenderer?.onTapCommandEntityKey;
  if (!key) return null;
  const command = answer?.frameworkUpdates?.entityBatchUpdate?.mutations?.find(
    (mutation) => mutation.entityKey === key,
  )?.payload?.commandEntity?.command;
  return command?.watchEndpoint?.videoId ?? null;
}

function headerOf(response: unknown): RawEditedHeader | undefined {
  return (response as EditResponse | undefined)?.newHeader
    ?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicResponsiveHeaderRenderer;
}

interface RawEditedHeader {
  secondSubtitle?: { runs?: { text?: string }[] };
  thumbnail?: { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: RawThumbnail[] } } };
  buttons?: { musicPlayButtonRenderer?: { onTapCommandEntityKey?: string } }[];
}

interface EditResponse {
  playlistEditResults?: {
    playlistEditVideoAddedResultData?: { videoId?: string; setVideoId?: string };
  }[];
  frameworkUpdates?: {
    entityBatchUpdate?: {
      mutations?: {
        entityKey?: string;
        payload?: { commandEntity?: { command?: { watchEndpoint?: { videoId?: string } } } };
      }[];
    };
  };
  newHeader?: {
    musicEditablePlaylistDetailHeaderRenderer?: {
      header?: { musicResponsiveHeaderRenderer?: RawEditedHeader };
    };
  };
}
