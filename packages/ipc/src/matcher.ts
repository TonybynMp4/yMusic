import {
  maxModelCandidates,
  type CandidateKind,
  type LibraryStatus,
  type MatchReason,
  type MatcherCandidate,
  type MatcherPick,
  type MatcherQuery,
  type MatcherStatus,
} from "./bindings.ts";
import { call } from "./tauri.ts";

export { maxModelCandidates };
export type {
  CandidateKind,
  LibraryStatus,
  MatchReason,
  MatcherCandidate,
  MatcherPick,
  MatcherQuery,
  MatcherStatus,
};

export async function matcherStatus(): Promise<MatcherStatus> {
  return call("matcherStatus");
}

export async function matcherDownload(): Promise<void> {
  await call("matcherDownload");
}

export async function matcherCancelDownload(): Promise<void> {
  await call("matcherCancelDownload");
}

export async function matcherRemove(): Promise<void> {
  await call("matcherRemove");
}

export async function matcherUnload(): Promise<void> {
  await call("matcherUnload");
}

export async function matcherPick(
  query: MatcherQuery,
  candidates: MatcherCandidate[],
): Promise<MatcherPick> {
  return call("matcherPick", query, candidates);
}
