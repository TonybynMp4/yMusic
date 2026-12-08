import { isTauri, type Update, updateCheck, updateInstall } from "@ymusic/ipc";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "./errors";

export interface UpdatesState {
  /** The newer release, once a check has found one. */
  update: Update | null;
  checking: boolean;
  /** Downloading and installing, until the app quits or it fails. */
  installing: boolean;
  /** The last check's outcome, for the About section. */
  status: string | null;
  /** Why the last install failed, to show where the button is. */
  installError: string | null;
  /** Hides the notice until the next start. */
  dismissed: boolean;
  check: () => Promise<void>;
  /** Installs the update when `update.install` is `in-app`, then the app restarts. */
  install: () => Promise<void>;
  dismiss: () => void;
}

/** Checks for a newer release once at startup when `automatic`, and on request. */
export function useUpdates(automatic: boolean): UpdatesState {
  // Once per start: turning the setting on later does not check straight
  // away, the button in Settings does.
  const [startup] = useState(automatic && isTauri);
  const [update, setUpdate] = useState<Update | null>(null);
  const [checking, setChecking] = useState(startup);
  const [status, setStatus] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  /** Fetches the latest release, with `checking` already set. */
  const fetchLatest = useCallback(
    () =>
      updateCheck()
        .then(
          (found) => {
            setUpdate(found);
            setStatus(found ? `Version ${found.version} is available.` : "yMusic is up to date.");
          },
          (error: unknown) => {
            console.warn("update check failed", error);
            setStatus("Could not check for updates.");
          },
        )
        .finally(() => setChecking(false)),
    [],
  );

  const check = useCallback(async () => {
    if (!isTauri) return;
    setChecking(true);
    await fetchLatest();
  }, [fetchLatest]);

  // Resolves just before the app quits for the new version to start, so a
  // success stays "installing" until then.
  const installer = useMutation({
    mutationFn: updateInstall,
    onError: (error) => console.warn("update install failed", error),
  });

  useEffect(() => {
    if (startup) void fetchLatest();
  }, [startup, fetchLatest]);

  return {
    update,
    checking,
    installing: installer.isPending || installer.isSuccess,
    status,
    installError: installer.error ? errorMessage(installer.error) : null,
    dismissed,
    check,
    install: () => installer.mutateAsync().catch(() => {}),
    dismiss: () => setDismissed(true),
  };
}
