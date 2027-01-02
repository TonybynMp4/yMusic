// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { expect, test } from "vitest";

import { LIKED_MUSIC, SUPERMIX } from "./libraryPlaylists.ts";
import { AutoPlaylistIconsContext, usePictures } from "./playlistIcon.tsx";

const pictures = [{ url: "https://www.gstatic.com/a.png", width: 192, height: 192 }];

function drawn(id: string, icons: boolean) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(AutoPlaylistIconsContext, { value: icons }, children);
  return renderHook(() => usePictures(id, pictures), { wrapper }).result.current;
}

test.each([LIKED_MUSIC, SUPERMIX])("%s keeps its picture unless icons are on", (id) => {
  expect(drawn(id, false)).toBe(pictures);
  expect(drawn(id, true)).toEqual([]);
});

test("the setting leaves other playlists alone", () => {
  expect(drawn("PLother", true)).toBe(pictures);
});
