// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type * as Ipc from "@ymusic/ipc";
import type { AccountSummary } from "@ymusic/youtube";

import { useAccount } from "./useAccount.ts";

const mocks = vi.hoisted(() => ({
  cookie: vi.fn<typeof Ipc.accountCookie>(),
  refresh: vi.fn<typeof Ipc.accountRefresh>(),
  signIn: vi.fn<typeof Ipc.accountSignIn>(),
  account: vi.fn<() => Promise<AccountSummary | null>>(),
  reset: vi.fn<() => void>(),
  expire: () => {},
}));
vi.mock("@ymusic/ipc", () => ({
  accountCookie: mocks.cookie,
  accountImport: vi.fn<typeof Ipc.accountImport>(),
  accountRefresh: mocks.refresh,
  accountRotate: async () => null,
  accountSignIn: mocks.signIn,
  accountSignOut: async () => {},
}));
vi.mock("./engine.ts", () => ({
  engine: { setCookie: async () => {}, renewCookie: async () => {}, account: mocks.account },
  onSessionExpired: (listener: () => void) => {
    mocks.expire = listener;
    return () => {};
  },
}));
vi.mock("./useBrowse.ts", () => ({ resetBrowseCache: mocks.reset }));

const as = (name: string) => ({ name, handle: `@${name}` }) as AccountSummary;

async function signedInAs(name: string) {
  mocks.cookie.mockResolvedValue("first");
  mocks.account.mockResolvedValue(as(name));
  const { result } = renderHook(() => useAccount());
  await waitFor(() => expect(result.current.account?.name).toBe(name));
  mocks.reset.mockClear();
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

it("forgets the pages on signing out, and again on signing in as someone else", async () => {
  const result = await signedInAs("a");
  act(() => result.current.signOut());
  await waitFor(() => expect(result.current.account).toBeNull());
  expect(mocks.reset).toHaveBeenCalledTimes(1);

  mocks.signIn.mockResolvedValue("second");
  mocks.account.mockResolvedValue(as("b"));
  act(() => result.current.signIn());
  await waitFor(() => expect(result.current.account?.name).toBe("b"));
  expect(mocks.reset).toHaveBeenCalledTimes(2);
});

it("keeps the pages when an expired session comes back as the same account", async () => {
  const result = await signedInAs("a");
  mocks.refresh.mockResolvedValue("newer");
  act(() => mocks.expire());
  expect(result.current.account).toBeNull();
  await waitFor(() => expect(result.current.account?.name).toBe("a"));
  expect(mocks.reset).not.toHaveBeenCalled();
});
