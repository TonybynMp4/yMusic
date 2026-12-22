import { useCallback, useEffect, useRef, useState } from "react";
import { sourceOf, type AudioQuality, type Track, type TrackId } from "@ymusic/core";

import type { BrowseActions } from "../Browse.tsx";
import { leaseOptions } from "../leases.ts";
import { previewStartSeconds } from "../matchReview.ts";
import { queryClient } from "../query.ts";

const PREVIEW_DURATION_MS = 25_000;

function audioGain(volume: number | null): number {
  if (volume === null) return 0;
  const clamped = Math.min(1, Math.max(0, volume));
  return clamped * clamped * clamped;
}

export interface AudioPreviewState {
  playingId: TrackId | null;
  loadingId: TrackId | null;
  error: string | null;
  toggle: (track: Track) => Promise<void>;
  stop: () => void;
  clearError: () => void;
}

/**
 * Plays a 25-second inline preview of a YouTube track using the listener's
 * configured audio quality, volume, and shared stream lease cache so they can
 * audition candidates without replacing their queue or logging a play in Recap.
 *
 * Failed YouTube previews report an inline error rather than falling back to
 * the main player. Local files still play in the main player and are labeled
 * "Play in player" in the UI.
 */
export function useAudioPreview(
  audioQuality: AudioQuality,
  volume: number | null,
  actions: BrowseActions,
): AudioPreviewState {
  const [playingId, setPlayingId] = useState<TrackId | null>(null);
  const [loadingId, setLoadingId] = useState<TrackId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const requestRef = useRef(0);
  /** The track playing or loading. */
  const activeIdRef = useRef<TrackId | null>(null);
  const gain = audioGain(volume);
  const gainRef = useRef(gain);

  useEffect(() => {
    gainRef.current = gain;
    if (audioRef.current) {
      audioRef.current.volume = gain;
    }
  }, [gain]);

  const stopAudio = useCallback(() => {
    requestRef.current += 1;
    activeIdRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const audio = audioRef.current;
    if (audio) {
      audioRef.current = null;
      audio.onended = null;
      audio.onerror = null;
      audio.onloadedmetadata = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
  }, []);

  const stop = useCallback(() => {
    stopAudio();
    setPlayingId(null);
    setLoadingId(null);
    setError(null);
  }, [stopAudio]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => stopAudio, [stopAudio]);

  const mainPlaying = actions.playing;
  // The player starting again, as from a media key, ends the preview.
  const [wasMainPlaying, setWasMainPlaying] = useState(mainPlaying);
  if (mainPlaying !== wasMainPlaying) {
    setWasMainPlaying(mainPlaying);
    if (mainPlaying) {
      setPlayingId(null);
      setLoadingId(null);
    }
  }
  useEffect(() => {
    if (mainPlaying) stopAudio();
  }, [mainPlaying, stopAudio]);

  // Read when a preview starts, so `toggle` stays the same function and rows
  // that did not change are not drawn again.
  const latest = useRef({ actions, audioQuality });
  useEffect(() => {
    latest.current = { actions, audioQuality };
  }, [actions, audioQuality]);

  const toggle = useCallback(
    async (track: Track) => {
      const wasActive = activeIdRef.current === track.id;
      stop();
      if (wasActive) return;
      const { onPlay, onToggle, playing } = latest.current.actions;

      if (sourceOf(track.id) === "local") {
        onPlay([track], track.id);
        return;
      }

      if (playing) onToggle();

      const req = ++requestRef.current;
      activeIdRef.current = track.id;
      setLoadingId(track.id);
      setError(null);
      try {
        const lease = await queryClient.fetchQuery(
          leaseOptions(latest.current.audioQuality, track.id),
        );
        if (requestRef.current !== req) return;

        const audio = new Audio();
        audio.preload = "auto";
        audio.volume = gainRef.current;

        const seekStart = () => {
          const offset = previewStartSeconds(audio.duration);
          if (offset > 0 && Number.isFinite(audio.duration) && offset < audio.duration - 5) {
            try {
              audio.currentTime = offset;
            } catch {
              // Ignore if the browser refuses seeking before playback begins.
            }
          }
        };

        audio.onloadedmetadata = seekStart;
        audio.onended = () => {
          if (requestRef.current === req) stop();
        };
        audio.onerror = () => {
          if (requestRef.current !== req) return;
          stopAudio();
          setPlayingId(null);
          setLoadingId(null);
          setError(`Inline preview could not decode "${track.title}".`);
        };

        audio.src = lease.url;
        audioRef.current = audio;
        await audio.play();
        if (requestRef.current !== req) {
          audio.pause();
          return;
        }
        if (audio.readyState >= 1) seekStart();
        setLoadingId(null);
        setPlayingId(track.id);
        timerRef.current = window.setTimeout(() => {
          if (requestRef.current === req) stop();
        }, PREVIEW_DURATION_MS);
      } catch (err) {
        if (requestRef.current !== req) return;
        stopAudio();
        setPlayingId(null);
        setLoadingId(null);
        const detail = err instanceof Error ? err.message : String(err);
        setError(`Could not play inline preview for "${track.title}": ${detail}`);
      }
    },
    [stop, stopAudio],
  );

  return {
    playingId,
    loadingId,
    error,
    toggle,
    stop,
    clearError,
  };
}
