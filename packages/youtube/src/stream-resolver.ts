import type { AudioQuality, StreamLease, VideoId } from "@ymusic/core";
import { ClientType, type Innertube } from "youtubei.js";

import {
  createFallbackPlayer,
  createPlayer,
  createSignedInPlayer,
  createVisitor,
  type FetchLike,
} from "./client.ts";
import { isGone, needsPremium } from "./not-playable.ts";
import { LIBRARY_VERSION } from "./player-extract.ts";
import { currentPlayerId, type PlayerScript, type PlayerScriptSource } from "./player-script.ts";
import { type BotGuardVm, PoTokenMinter } from "./po-token.ts";
import { FREE_BEST_ITAG, isSubscriber, PREMIUM_ITAGS } from "./premium.ts";
import { retryable } from "./retryable.ts";
import { resolveStream } from "./stream.ts";

/**
 * How long one fallback session is reused. Its token is bound to a visitor id,
 * and the integrity token behind it lasts twelve hours; half that leaves room.
 */
const FALLBACK_SESSION_MS = 6 * 60 * 60 * 1000;

export interface ResolveOptions {
  /**
   * The player client of a lease that resolved fine but then failed to play
   * (a 403 on the stream shows up only in mpv, never here). Resolving starts
   * on the client after it.
   */
  refused?: string | null;
  quality?: AudioQuality;
}

interface PlayerClient {
  name: string;
  resolve: (videoId: VideoId, quality: AudioQuality) => Promise<StreamLease>;
}

/**
 * Turns a video id into a stream, trying one player client after another, and
 * keeps those clients between songs.
 */
export class StreamResolver {
  readonly #fetch: FetchLike;
  /** The session as it is now, which the engine holds. Null when signed out. */
  readonly #cookie: () => string | null;
  readonly #playerScriptSource: PlayerScriptSource;
  readonly #minter: PoTokenMinter | null;
  #player: Promise<Innertube> | null = null;
  #signedInPlayer: Promise<Innertube> | null = null;
  #playerScript: Promise<PlayerScript> | null = null;
  /** Whether the account has Premium, null when the page did not say. */
  #premium: Promise<boolean | null> | null = null;
  #fallback: { youtube: Promise<Innertube>; expiresAt: number } | null = null;

  /** Without `botguard` there is no PO-token client to fall back on. */
  constructor(options: {
    fetch: FetchLike;
    botguard?: BotGuardVm | undefined;
    playerScript: PlayerScriptSource;
    cookie: () => string | null;
  }) {
    this.#fetch = options.fetch;
    this.#cookie = options.cookie;
    this.#playerScriptSource = options.playerScript;
    this.#minter = options.botguard ? new PoTokenMinter(options.fetch, options.botguard) : null;
  }

  /** Drops what belonged to the last account. A rotated cookie is the same account. */
  accountChanged(): void {
    this.#signedInPlayer = null;
    this.#premium = null;
  }

  /**
   * Signed in, `WEB_REMIX` first: it is the only client that serves Premium's
   * formats as plain URLs, and the one YouTube Music's own site plays through.
   * Then `VISIONOS`, which needs no token and no evaluator, so it is fast and
   * has the fewest moving parts. Then the PO-token client. Anything that goes
   * wrong on one, short of YouTube saying the video is gone, is retried on the
   * next.
   *
   * A Premium-only song refused by the signed-in `WEB_REMIX` means the account
   * has no Premium, and the anonymous clients after it cannot do better. Signed
   * out, every client is tried, and a Premium-only refusal from any of them is
   * the error that stands, so the player can say why.
   */
  async resolve(videoId: VideoId, options: ResolveOptions = {}): Promise<StreamLease> {
    const quality = options.quality ?? "high";
    const clients = this.#playerClients();
    // A client not in the list (one from before signing in, say) skips the first.
    const tries =
      options.refused == null
        ? clients
        : clients.slice(clients.findIndex((c) => c.name === options.refused) + 1 || 1);
    if (tries.length === 0) throw new Error(`no player client left after ${options.refused}`);
    const errors: unknown[] = [];
    for (const { name, resolve } of tries) {
      try {
        const lease = await this.#judge(await resolve(videoId, quality), quality);
        console.info(`resolved ${videoId} as itag ${lease.itag} through ${lease.playerClient}`);
        return lease;
      } catch (error) {
        if (isGone(error) || (name === ClientType.MUSIC && needsPremium(error))) throw error;
        console.warn(`${name} could not resolve ${videoId}: ${describe(error)}`);
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    const premium = errors.find(needsPremium);
    if (premium !== undefined) throw premium;
    throw new AggregateError(
      errors,
      `could not resolve a stream: ${errors.map(describe).join("; then ")}`,
    );
  }

  #playerClients(): PlayerClient[] {
    const clients: PlayerClient[] = [];
    if (this.#cookie() !== null) {
      clients.push({
        name: ClientType.MUSIC,
        resolve: async (videoId, quality) =>
          resolveStream(await this.#signedInPlayerClient(), videoId, { quality, music: true }),
      });
    }
    clients.push({
      name: ClientType.VISIONOS,
      resolve: async (videoId, quality) =>
        resolveStream(await this.#playerClient(), videoId, { quality }),
    });
    const minter = this.#minter;
    if (minter !== null) {
      clients.push({
        name: ClientType.TV_SIMPLY,
        resolve: async (videoId, quality) =>
          resolveStream(await this.#fallbackClient(minter), videoId, {
            quality,
            poToken: await minter.mint(videoId),
          }),
      });
    }
    return clients;
  }

  /**
   * Marks a lease degraded when a signed-in account on "high" got less than
   * its best because `WEB_REMIX` did not serve it: anything but a Premium
   * format for a Premium account, anything below Opus 251 for a free one.
   * "normal" and "low" pick the same formats on every client, so a fallback
   * there sounds the same and is not worth mentioning.
   */
  async #judge(lease: StreamLease, quality: AudioQuality): Promise<StreamLease> {
    if (lease.isPremiumFormat) this.#premium = Promise.resolve(true);
    if (this.#cookie() === null || quality !== "high" || lease.playerClient === ClientType.MUSIC) {
      return lease;
    }
    const premium = await this.#isPremium();
    const best = premium ? PREMIUM_ITAGS : [...PREMIUM_ITAGS, FREE_BEST_ITAG];
    if (lease.itag !== null && best.includes(lease.itag)) return lease;
    return { ...lease, degraded: degradedReason(lease, premium === true) };
  }

  /** Asked once per sign-in, and only when a fallback needs judging. */
  #isPremium(): Promise<boolean | null> {
    const cookie = this.#cookie();
    if (cookie === null) return Promise.resolve(null);
    this.#premium ??= isSubscriber(this.#fetch, cookie).catch((error: unknown) => {
      console.warn(`could not tell whether the account has Premium: ${describe(error)}`);
      this.#premium = null;
      return null;
    });
    return this.#premium;
  }

  /**
   * YouTube's player script, analysed, which every player client deciphers
   * with. Fetched once for the engine's life, as the clients were before: the
   * slowest step on the whole path. Held as a promise so two tracks resolving
   * together share one.
   */
  #analysedPlayerScript(): Promise<PlayerScript> {
    this.#playerScript ??= retryable(
      (async () => this.#playerScriptSource(await currentPlayerId(this.#fetch), LIBRARY_VERSION))(),
      () => {
        this.#playerScript = null;
      },
    );
    return this.#playerScript;
  }

  /** Also created once, held as a promise for the same reason. */
  #playerClient(): Promise<Innertube> {
    this.#player ??= retryable(createPlayer({ fetch: this.#fetch }), () => {
      this.#player = null;
    });
    return this.#player;
  }

  /**
   * The signed-in `WEB_REMIX` client, created once per sign-in. Each request
   * carries the session as it is now, as the browsing client's do, so a
   * rotation reaches it too.
   */
  #signedInPlayerClient(): Promise<Innertube> {
    const cookie = this.#cookie();
    if (cookie === null) return Promise.reject(new Error("sign in to YouTube Music first"));
    const fetch: FetchLike = (input, init) => {
      const headers = new Headers(init?.headers);
      const current = this.#cookie();
      if (headers.has("cookie") && current !== null) headers.set("cookie", current);
      return this.#fetch(input, { ...init, headers });
    };
    this.#signedInPlayer ??= retryable(
      (async () =>
        createSignedInPlayer({ fetch, cookie, script: await this.#analysedPlayerScript() }))(),
      () => {
        this.#signedInPlayer = null;
      },
    );
    return this.#signedInPlayer;
  }

  #fallbackClient(minter: PoTokenMinter): Promise<Innertube> {
    if (this.#fallback === null || this.#fallback.expiresAt <= Date.now()) {
      const youtube = (async () => {
        const visitorData = await createVisitor({ fetch: this.#fetch });
        return createFallbackPlayer({
          fetch: this.#fetch,
          visitorData,
          sessionToken: await minter.mint(visitorData),
          script: await this.#analysedPlayerScript(),
        });
      })();
      this.#fallback = {
        youtube: retryable(youtube, () => {
          this.#fallback = null;
        }),
        expiresAt: Date.now() + FALLBACK_SESSION_MS,
      };
    }
    return this.#fallback.youtube;
  }
}

const CODEC_NAMES: Partial<Record<StreamLease["codec"], string>> = { opus: "Opus", aac: "AAC" };

/** The tooltip for a degraded song, in the listener's terms. */
export function degradedReason(lease: StreamLease, premium: boolean): string {
  const codec = CODEC_NAMES[lease.codec] ?? lease.codec;
  const playing = lease.bitrate
    ? `${Math.round(lease.bitrate / 1000)} kbps ${codec}`
    : `${codec} (itag ${lease.itag})`;
  const best = premium ? "Premium's 256 kbps" : "160 kbps Opus";
  return `Playing at ${playing} instead of ${best}. YouTube Music's web player would not play this song, so it came through another client.`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
