// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { TrackId, type Track } from "@ymusic/core";

import type { BrowseActions } from "../Browse.tsx";
import { queryClient } from "../query.ts";
import { useAudioPreview } from "./useAudioPreview.ts";

vi.mock("../leases.ts", () => ({
  leaseOptions: (_quality: string, id: string) => ({
    queryKey: ["lease", id],
    queryFn: () => Promise.resolve({ url: `https://example.test/${id}` }),
  }),
}));

const song = { id: TrackId.parse("yt:AAAAAAAAAAA"), title: "Song" } as Track;
const onToggle = vi.fn<() => void>();
const pause = vi.fn<() => void>();

const render = (playing: boolean) =>
  renderHook(
    (props: { playing: boolean }) =>
      useAudioPreview("high" as never, 1, { ...props, onToggle } as unknown as BrowseActions),
    { initialProps: { playing } },
  );

beforeEach(() => {
  queryClient.clear();
  onToggle.mockReset();
  pause.mockReset();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockReturnValue();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("pauses the player for a preview, and stops the preview when the player starts again", async () => {
  const { result, rerender } = render(true);
  const { toggle } = result.current;
  await act(() => result.current.toggle(song));
  expect(onToggle).toHaveBeenCalledTimes(1);
  rerender({ playing: false });
  expect(result.current.playingId).toBe(song.id);
  expect(pause).not.toHaveBeenCalled();

  rerender({ playing: true });
  expect(result.current.playingId).toBeNull();
  expect(pause).toHaveBeenCalledTimes(1);
  // The rows are memoized on it.
  expect(result.current.toggle).toBe(toggle);
});

it("stops a preview that is asked for twice", async () => {
  const { result } = render(false);
  await act(() => result.current.toggle(song));
  expect(result.current.playingId).toBe(song.id);
  await act(() => result.current.toggle(song));
  expect(result.current.playingId).toBeNull();
  expect(onToggle).not.toHaveBeenCalled();
});
