import type { Innertube } from "youtubei.js";

/**
 * Calls to YouTube's private API (InnerTube), sent as the browsing client,
 * `YTMUSIC` to youtubei.js. The session cookie comes from that client, and
 * YouTube flags a cookie sent by another one. youtubei.js's own helpers often
 * use the plain web or TV client, so prefer these.
 */
const CLIENT = "YTMUSIC";

type Args = Record<string, unknown>;

/** The answer as YouTube sent it, under `data`. */
export function callMusic(youtube: Innertube, endpoint: string, args: Args) {
  return youtube.actions.execute(endpoint, { ...args, client: CLIENT, parse: false });
}

/** The answer parsed into youtubei.js's nodes. */
export function callMusicParsed<T extends string>(youtube: Innertube, endpoint: T, args: Args) {
  return youtube.actions.execute(endpoint, { ...args, client: CLIENT, parse: true });
}
