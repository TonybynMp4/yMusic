// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ImportPreview, ImportRecord } from "@ymusic/ipc";

import { useTakeoutPreview } from "./useTakeoutPreview.ts";

const ipc = vi.hoisted(() => ({
  historyDiscardTakeoutPreview: vi.fn<(token: string) => Promise<void>>(),
  historyImportTakeout: vi.fn<(token: string) => Promise<ImportRecord>>(),
}));
vi.mock("@ymusic/ipc", () => ipc);

const file = { token: "takeout-1" } as ImportPreview;
const discarded = () => ipc.historyDiscardTakeoutPreview.mock.calls.map(([token]) => token);

beforeEach(() => {
  ipc.historyDiscardTakeoutPreview.mockReset().mockResolvedValue();
  ipc.historyImportTakeout.mockReset().mockResolvedValue({} as ImportRecord);
});
afterEach(cleanup);

it("drops a preview nobody imported when the page is left", () => {
  const { result, unmount } = renderHook(useTakeoutPreview);
  act(() => result.current.show(file));
  expect(result.current.preview).toBe(file);
  expect(discarded()).toEqual([]);
  unmount();
  expect(discarded()).toEqual(["takeout-1"]);
});

it("drops a file that is read after the page is left", () => {
  const { result, unmount } = renderHook(useTakeoutPreview);
  const { show } = result.current;
  unmount();
  show(file);
  expect(discarded()).toEqual(["takeout-1"]);
});

it("drops a cancelled preview once", () => {
  const { result, unmount } = renderHook(useTakeoutPreview);
  act(() => result.current.show(file));
  act(() => result.current.cancel());
  expect(result.current.preview).toBeNull();
  unmount();
  expect(discarded()).toEqual(["takeout-1"]);
});

it("leaves the token of a running import alone", async () => {
  let finish: (record: ImportRecord) => void = () => {};
  ipc.historyImportTakeout.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const { result, unmount } = renderHook(useTakeoutPreview);
  act(() => result.current.show(file));
  const importing = result.current.commit(file.token);
  unmount();
  finish({} as ImportRecord);
  await importing;
  expect(discarded()).toEqual([]);
});

it("keeps a preview whose import failed, until the page is left", async () => {
  ipc.historyImportTakeout.mockRejectedValue(new Error("locked"));
  const { result, unmount } = renderHook(useTakeoutPreview);
  act(() => result.current.show(file));
  await act(() => expect(result.current.commit(file.token)).rejects.toThrow("locked"));
  expect(result.current.preview).toBe(file);
  expect(discarded()).toEqual([]);
  unmount();
  expect(discarded()).toEqual(["takeout-1"]);
});

it("drops a preview whose import fails after the page is left", async () => {
  let fail: (err: Error) => void = () => {};
  ipc.historyImportTakeout.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const { result, unmount } = renderHook(useTakeoutPreview);
  act(() => result.current.show(file));
  const importing = result.current.commit(file.token);
  unmount();
  fail(new Error("locked"));
  await expect(importing).rejects.toThrow("locked");
  expect(discarded()).toEqual(["takeout-1"]);
});
