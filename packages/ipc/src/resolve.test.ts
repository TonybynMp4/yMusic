import type { TrackId } from "@ymusic/core";
import { expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn<(command: string) => Promise<unknown>>());
vi.mock("@tauri-apps/api/core", () => ({ Channel: vi.fn<() => void>(), invoke }));

// `isTauri` is read once, when the module loads.
vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
const { libraryResolve, MissingTrackError } = await import("./library.ts");

const id = "local:1" as TrackId;

it("tells a song that is gone from a lookup that failed", async () => {
  invoke.mockRejectedValueOnce({ missing: true, message: "no longer on disk" });
  await expect(libraryResolve(id)).rejects.toThrow(new MissingTrackError("no longer on disk"));

  invoke.mockRejectedValueOnce({ missing: false, message: "database is locked" });
  const failed = await libraryResolve(id).catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(Error);
  expect(failed).not.toBeInstanceOf(MissingTrackError);
  expect(failed).toMatchObject({ message: "database is locked" });
});

it("leaves an error Tauri itself raised as it is", async () => {
  invoke.mockRejectedValueOnce("missing required key id");
  await expect(libraryResolve(id)).rejects.toBe("missing required key id");
});
