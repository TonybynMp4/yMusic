import { isTauri, type Update, updateCheck, updateInstall } from "@ymusic/ipc";
import { useCallback, useEffect, useState } from "react";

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
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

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

  const install = useCallback(async () => {
    setInstalling(true);
    setInstallError(null);
    try {
      // Resolves just before the app quits for the new version to start.
      await updateInstall();
    } catch (error: unknown) {
      console.warn("update install failed", error);
      setInstallError(typeof error === "string" ? error : "Could not install the update.");
      setInstalling(false);
    }
  }, []);

  useEffect(() => {
    if (startup) void fetchLatest();
  }, [startup, fetchLatest]);

  return {
    update,
    checking,
    installing,
    status,
    installError,
    dismissed,
    check,
    install,
    dismiss: () => setDismissed(true),
  };
}
