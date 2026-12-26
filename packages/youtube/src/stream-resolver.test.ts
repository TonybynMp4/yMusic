import type { StreamLease, VideoId } from "@ymusic/core";
import type { Innertube } from "youtubei.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSignedInPlayer } from "./client.ts";
import { NotPlayableError } from "./not-playable.ts";
import type { BotGuardVm } from "./po-token.ts";
import { resolveStream } from "./stream.ts";
import { StreamResolver } from "./stream-resolver.ts";

/** Each client is its name, so `resolveStream` can tell who was asked. */
const client = vi.hoisted(() => (name: string) => async () => name as unknown as Innertube);

vi.mock("./client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client.ts")>()),
  createPlayer: vi.fn<() => Promise<Innertube>>(client("VISIONOS")),
  createSignedInPlayer: vi.fn<typeof createSignedInPlayer>(client("WEB_REMIX")),
  createVisitor: async () => "visitor",
  createFallbackPlayer: client("TV_SIMPLY"),
}));
vi.mock("./po-token.ts", () => ({
  PoTokenMinter: class {
    mint = async (id: string) => `token for ${id}`;
  },
}));
vi.mock("./player-script.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./player-script.ts")>()),
  currentPlayerId: async () => "abc",
}));
vi.mock("./stream.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./stream.ts")>()),
  resolveStream: vi.fn<typeof resolveStream>(),
}));

const song = "lYBUbBu4W08" as VideoId;
const gone = new NotPlayableError("ERROR", "This video is unavailable");
const premiumOnly = new NotPlayableError(
  "UNPLAYABLE",
  "This video is only available to Music Premium members",
);

let cookie: string | null;
let asked: string[];
/** What each client answers with, a lease unless a test says otherwise. */
let refusals: Record<string, Error>;
let resolver: StreamResolver;
/** Answers every request with an empty page, so nothing reaches YouTube. */
const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response());

function createResolver(botguard?: BotGuardVm): StreamResolver {
  return new StreamResolver({
    fetch,
    botguard,
    playerScript: async () => ({}) as never,
    cookie: () => cookie,
  });
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(createSignedInPlayer).mockClear();
  fetch.mockClear();
  cookie = "SID=test";
  asked = [];
  refusals = {};
  vi.mocked(resolveStream).mockImplementation(async (youtube) => {
    const name = youtube as unknown as string;
    asked.push(name);
    if (refusals[name]) throw refusals[name];
    return { itag: 251, playerClient: name } as StreamLease;
  });
  resolver = createResolver();
});

describe("the player clients a song is tried on", () => {
  it("starts with the signed-in client, and leaves it out when signed out", async () => {
    await resolver.resolve(song);
    cookie = null;
    await resolver.resolve(song);
    expect(asked).toEqual(["WEB_REMIX", "VISIONOS"]);
  });

  it("goes on to the next when one fails", async () => {
    refusals = { WEB_REMIX: new Error("503") };
    expect((await resolver.resolve(song)).playerClient).toBe("VISIONOS");
  });

  it("starts after the client whose stream was refused", async () => {
    await resolver.resolve(song, { refused: "WEB_REMIX" });
    expect(asked).toEqual(["VISIONOS"]);
    await expect(resolver.resolve(song, { refused: "VISIONOS" })).rejects.toThrow(
      "no player client left",
    );
  });

  it("stops at a video that is gone, or Premium only for this account", async () => {
    refusals = { WEB_REMIX: gone };
    await expect(resolver.resolve(song)).rejects.toBe(gone);
    refusals = { WEB_REMIX: premiumOnly };
    await expect(resolver.resolve(song)).rejects.toBe(premiumOnly);
    expect(asked).toEqual(["WEB_REMIX", "WEB_REMIX"]);
  });

  it("reports the Premium refusal over the other clients' errors", async () => {
    refusals = { WEB_REMIX: new Error("503"), VISIONOS: premiumOnly };
    await expect(resolver.resolve(song)).rejects.toBe(premiumOnly);
  });

  it("ends with the PO-token client, with a token for the song", async () => {
    resolver = createResolver({} as BotGuardVm);
    refusals = { WEB_REMIX: new Error("503"), VISIONOS: new Error("503") };
    expect((await resolver.resolve(song)).playerClient).toBe("TV_SIMPLY");
    expect(asked).toEqual(["WEB_REMIX", "VISIONOS", "TV_SIMPLY"]);
    expect(vi.mocked(resolveStream).mock.lastCall![2]).toMatchObject({
      poToken: `token for ${song}`,
    });
  });

  it("tries every client on a Premium-only song when signed out", async () => {
    cookie = null;
    resolver = createResolver({} as BotGuardVm);
    refusals = { VISIONOS: premiumOnly };
    expect((await resolver.resolve(song)).playerClient).toBe("TV_SIMPLY");
    refusals = { VISIONOS: premiumOnly, TV_SIMPLY: new Error("503") };
    await expect(resolver.resolve(song)).rejects.toBe(premiumOnly);
    expect(asked).toEqual(["VISIONOS", "TV_SIMPLY", "VISIONOS", "TV_SIMPLY"]);
  });
});

describe("the signed-in client", () => {
  it("is kept between songs and replaced for another account", async () => {
    await resolver.resolve(song);
    await resolver.resolve(song);
    expect(createSignedInPlayer).toHaveBeenCalledTimes(1);
    cookie = "SID=other";
    resolver.accountChanged();
    await resolver.resolve(song);
    expect(createSignedInPlayer).toHaveBeenCalledTimes(2);
  });

  it("sends the cookie as it is after a rotation", async () => {
    await resolver.resolve(song);
    const sending = vi.mocked(createSignedInPlayer).mock.calls[0]![0].fetch;
    cookie = "SID=rotated";
    await sending("https://music.youtube.com/", { headers: { Cookie: "SID=test" } });
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get("cookie")).toBe("SID=rotated");
  });
});
