import { type ReactNode, useEffect, useState } from "react";
import type { AudioQuality } from "@ymusic/core";
import {
  accountBrowsers,
  type AudioDevice,
  type Browser,
  autostartGet,
  autostartSet,
  cacheClear,
  cacheSize,
  historyClear,
  historyImports,
  historyPickTakeout,
  historyUndoImport,
  isTauri,
  openLogsFolder,
  platformSummary,
  type PlatformSummary,
  playerAudioDevices,
  type SearchHistory,
  type StableVolume,
} from "@ymusic/ipc";
import {
  IconBrandGoogle,
  IconChevronDown,
  IconChevronRight,
  IconExternalLink,
  IconFolderOpen,
  IconFolderPlus,
  IconLogout,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useMutation, useQuery } from "@tanstack/react-query";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Art } from "@/components/Art";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ScanSummary } from "./Sidebar.tsx";
import { useHistorySaved } from "./recap.ts";
import type { AccountState } from "./useAccount.ts";
import { searchHistoryIn } from "./useSearchHistory.ts";
import type { LocalLibrary } from "./useLocalLibrary.ts";
import { clearBrowseCache } from "./useBrowse.ts";
import { clearSongYears } from "./useSongYear.ts";
import { queryClient } from "./query.ts";
import { errorMessage } from "./errors.ts";
import { useTakeoutPreview } from "./useTakeoutPreview.ts";
import type { UpdatesState } from "./useUpdates.ts";
import type { SettingsState } from "./useSettings.ts";

interface Props {
  settings: SettingsState;
  library: LocalLibrary;
  updates: UpdatesState;
  account: AccountState;
}

/** Every setting on one page, in sections, as YouTube Music lays its own out. */
export function SettingsView({ settings: { settings, update }, library, updates, account }: Props) {
  const devices = useAudioDevices();
  const available = updates.update;
  const platform = usePlatform();
  const version = platform?.appVersion ?? null;
  // Assumed there until the summary says otherwise.
  const hasTray = platform?.hasTray ?? true;
  const hasAutostart = platform?.hasAutostart ?? true;
  const signedIn = account.account !== null;
  const searchHistory = searchHistoryIn(settings.searchHistory, signedIn);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-3 pt-2 pb-8">
      <h1 className="text-3xl font-bold tracking-tight">Settings</h1>

      {isTauri && <AccountSection state={account} />}

      <Section title="Playback">
        <Row
          label="Autoplay"
          description="When the queue runs out, keep playing similar songs."
          control={
            <Switch
              checked={settings.autoplay}
              onCheckedChange={(autoplay) => update({ autoplay })}
            />
          }
        />
        <Row
          label="Skip disliked songs"
          description="Songs you disliked are skipped when they come up in the queue. Ones you pick still play."
          control={
            <Switch
              checked={settings.skipDisliked}
              onCheckedChange={(skipDisliked) => update({ skipDisliked })}
            />
          }
        />
        <Row
          label="Audio quality"
          description="Applies from the next song."
          control={
            <Choice
              value={settings.audioQuality}
              options={QUALITIES}
              onChange={(audioQuality) => update({ audioQuality })}
            />
          }
        />
        <Row
          label="Stable volume"
          description="Evens out songs mastered louder or quieter than others. Local files use their ReplayGain tags."
          control={
            <Choice
              value={settings.stableVolume}
              options={STABLE_VOLUME}
              onChange={(stableVolume) => update({ stableVolume })}
            />
          }
        />
        <Row
          label="Output device"
          control={
            <Choice
              className="w-64"
              value={settings.audioDevice}
              options={deviceOptions(devices, settings.audioDevice)}
              onChange={(audioDevice) => update({ audioDevice })}
            />
          }
        />
        <Row
          label="Stats for nerds"
          description="Shows the stream, stable volume's gain, and the loudness and peaks of the song playing, over the artwork in the expanded player."
          control={
            <Switch
              checked={settings.statsForNerds}
              onCheckedChange={(statsForNerds) => update({ statsForNerds })}
            />
          }
        />
      </Section>

      <Section title="Library">
        {library.folders.map((path) => (
          <div key={path} className="flex items-center gap-4 py-2 pr-2 pl-4">
            <span className="min-w-0 flex-1 truncate text-sm" title={path}>
              {path}
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove ${path}`}
              disabled={library.loading}
              onClick={() => void library.removeFolder(path)}
            >
              <IconX />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2 px-4 py-3">
          <span className="flex-1 text-xs text-muted-foreground">
            {library.folders.length === 0
              ? "Add a folder to play the music files in it."
              : "Removing a folder takes its songs out of yMusic, not off the disk."}
          </span>
          <Button
            variant="outline"
            disabled={library.loading || library.folders.length === 0}
            onClick={() => void library.rescan()}
          >
            <IconRefresh />
            Rescan
          </Button>
          <Button
            variant="outline"
            disabled={library.loading}
            onClick={() => void library.addFolder()}
          >
            <IconFolderPlus />
            Add folder
          </Button>
        </div>
        {library.report && <ScanSummary report={library.report} />}
      </Section>

      <Section title="Privacy">
        <Row
          label="Pause watch history"
          description="Songs you play stop going into your YouTube history."
          control={
            <Switch
              checked={settings.pauseWatchHistory}
              onCheckedChange={(pauseWatchHistory) => update({ pauseWatchHistory })}
            />
          }
        />
        <Row
          label="Listening history on this device"
          description="Every song you hear, from YouTube or your files, kept on this computer for Recap. Recap asks YouTube for pictures of your top artists, without your account. If you turn this off, the song playing now is still recorded."
          control={
            <Switch
              checked={settings.keepListeningHistory}
              onCheckedChange={(keepListeningHistory) => update({ keepListeningHistory })}
            />
          }
        />
        {isTauri && <ImportListeningHistoryRow />}
        {isTauri && <ClearListeningHistoryRow />}
        <Row
          label="Search history"
          description={SEARCH_HISTORY_DETAIL[searchHistory]}
          control={
            <Choice
              value={searchHistory}
              options={SEARCH_HISTORY.map((option) =>
                option.value === "youtube" && !signedIn ? { ...option, disabled: true } : option,
              )}
              onChange={(choice) => update({ searchHistory: choice })}
            />
          }
        />
      </Section>

      <Section title="App">
        {isTauri && (
          <AutostartRow supported={hasAutostart} inTray={settings.closeToTray && hasTray} />
        )}
        <Row
          label="Keep playing in the tray"
          description={
            hasTray
              ? "Closing the window leaves the music playing. Quit from the tray icon."
              : "Needs a system tray. On Linux, install libayatana-appindicator3-1."
          }
          control={
            <Switch
              checked={settings.closeToTray && hasTray}
              disabled={!hasTray}
              onCheckedChange={(closeToTray) => update({ closeToTray })}
            />
          }
        />
        <Row
          label="Check for updates"
          description="Looks for a new release each time yMusic starts."
          control={
            <Switch
              checked={settings.checkForUpdates}
              onCheckedChange={(checkForUpdates) => update({ checkForUpdates })}
            />
          }
        />
        <Row
          label="Include prereleases"
          description="Test versions that come out before a release. They can have bugs."
          control={
            <Switch
              checked={settings.includePrereleases}
              onCheckedChange={(includePrereleases) => update({ includePrereleases })}
            />
          }
        />
        {isTauri && <CacheRow />}
        <div className="flex items-center gap-6 px-4 py-3">
          <span className="flex-1 text-sm text-muted-foreground">
            {updates.installError ?? updates.status ?? "Find out whether a newer version is out."}
          </span>
          {available?.install === "in-app" ? (
            <Button disabled={updates.installing} onClick={() => void updates.install()}>
              {updates.installing ? "Updating…" : `Update to ${available.version}`}
            </Button>
          ) : available ? (
            <Button onClick={() => void openUrl(available.url)}>Get {available.version}</Button>
          ) : (
            <Button
              variant="outline"
              disabled={updates.checking}
              onClick={() => void updates.check()}
            >
              Check now
            </Button>
          )}
        </div>
      </Section>

      <Section title="About">
        <Row label="Version" control={<span className="text-sm">{version ?? "Unknown"}</span>} />
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Button
            variant="outline"
            onClick={() =>
              void openLogsFolder().catch((error: unknown) =>
                console.warn("could not open the logs folder", error),
              )
            }
          >
            <IconFolderOpen />
            Open logs folder
          </Button>
          <Button variant="outline" onClick={() => void openUrl(REPOSITORY)}>
            <IconExternalLink />
            Source code
          </Button>
          <Button variant="outline" onClick={() => void openUrl(`${REPOSITORY}/issues/new`)}>
            <IconExternalLink />
            Report a problem
          </Button>
        </div>
      </Section>
    </div>
  );
}

const QUALITIES: { value: AudioQuality; label: string }[] = [
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
];

const SEARCH_HISTORY: { value: SearchHistory; label: string }[] = [
  { value: "youtube", label: "YouTube" },
  { value: "device", label: "On this device" },
  { value: "off", label: "Off" },
];

const SEARCH_HISTORY_DETAIL: Record<SearchHistory, string> = {
  youtube:
    "A search goes into your YouTube search history when you press Enter or play or open a result, and recent ones come from there. Results are personalised once you press Enter.",
  device:
    "Recent searches are kept on this device. Searches are sent without your account, so they stay out of your YouTube search history and results are not personalised.",
  off: "Searches are not remembered anywhere. They are sent without your account, so results are not personalised.",
};

const STABLE_VOLUME: { value: StableVolume; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "on", label: "On" },
  { value: "loudOnly", label: "Only loud songs" },
];

function AccountSection({ state }: { state: AccountState }) {
  const { account } = state;
  const [browser, setBrowser] = useState<string | null>(null);
  const browsers = useBrowsers(account === null);
  if (account !== null) {
    return (
      <Section title="Account">
        <div className="flex items-center gap-3 px-4 py-3">
          <Art
            thumbnails={account.photoUrl ? [{ url: account.photoUrl, width: 88, height: 88 }] : []}
            width={40}
            lazy={false}
            className="size-10 shrink-0 overflow-hidden rounded-full bg-secondary"
            fallback={account.name.slice(0, 1).toUpperCase()}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm">{account.name}</span>
            {account.handle && (
              <span className="truncate text-xs text-muted-foreground">{account.handle}</span>
            )}
          </span>
          <Button variant="outline" disabled={state.busy} onClick={state.signOut}>
            <IconLogout />
            Sign out
          </Button>
        </div>
      </Section>
    );
  }
  const chosen = browser ?? browsers[0]?.id ?? null;
  return (
    <Section title="Account">
      <Row
        label="Sign in"
        action
        description={
          state.error ?? "Your library, playlists and history come from your YouTube account."
        }
        control={
          <Button disabled={state.busy} onClick={state.signIn}>
            <IconBrandGoogle />
            Sign in with Google
          </Button>
        }
      />
      <Row
        label="Import from a browser"
        action
        description="Uses the session of a browser that is already signed in to YouTube."
        control={
          browsers.length === 0 ? (
            <span className="text-sm text-muted-foreground">No supported browser found</span>
          ) : (
            <span className="flex items-center gap-2">
              <Choice
                className="w-48"
                value={chosen ?? ""}
                options={browsers.map((b) => ({ value: b.id, label: b.name }))}
                onChange={setBrowser}
              />
              <Button
                variant="outline"
                disabled={state.busy || chosen === null}
                onClick={() => chosen !== null && state.importFrom(chosen)}
              >
                Import
              </Button>
            </span>
          )
        }
      />
    </Section>
  );
}

/**
 * The login entry. Read each time the page opens, since the system's startup
 * list can remove it while the app runs. The switch holds the asked-for state
 * and stays disabled until Rust answers.
 */
function AutostartRow(props: { supported: boolean; inTray: boolean }) {
  const entry = useQuery({
    queryKey: ["autostart"],
    queryFn: () =>
      autostartGet().catch((error: unknown) => {
        console.warn("could not read the login entry", error);
        throw error;
      }),
    enabled: props.supported,
    staleTime: 0,
  });
  const setting = useMutation({
    mutationFn: autostartSet,
    onSuccess: (on) => queryClient.setQueryData(["autostart"], on),
    onError: (error) => {
      console.warn("could not change the login entry", error);
      return queryClient.invalidateQueries({ queryKey: ["autostart"] });
    },
  });
  const on = setting.isPending ? setting.variables : (entry.data ?? false);
  let description = props.inTray
    ? "Starts yMusic in the tray when you log in."
    : "Opens yMusic when you log in.";
  if (entry.error) description = `Could not read the login entry: ${errorMessage(entry.error)}`;
  if (!props.supported) description = "Not available on this system yet.";
  return (
    <Row
      label="Open at login"
      description={description}
      control={
        <Switch
          checked={on}
          disabled={!props.supported || entry.data === undefined || setting.isPending}
          onCheckedChange={(next) => setting.mutate(next)}
        />
      }
    />
  );
}

/**
 * Imports past YouTube Music plays from a Google Takeout ZIP or JSON file,
 * previewing counts and date range before writing, and lists past imports
 * with an undo action.
 */
function ImportListeningHistoryRow() {
  const saved = useHistorySaved();
  const takeout = useTakeoutPreview();
  const { preview } = takeout;
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  /** The import whose Undo was clicked once. */
  const [armedUndo, setArmedUndo] = useState<number | null>(null);
  useEffect(() => {
    if (armedUndo === null) return;
    const timer = setTimeout(() => setArmedUndo(null), 4000);
    return () => clearTimeout(timer);
  }, [armedUndo]);

  const imports = useQuery({
    queryKey: ["history-imports"],
    queryFn: historyImports,
    enabled: isTauri,
    staleTime: 0,
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["history-imports"] }),
      queryClient.invalidateQueries({ queryKey: ["recap"] }),
      queryClient.invalidateQueries({ queryKey: ["match-review"] }),
      queryClient.invalidateQueries({ queryKey: ["match-review-count"] }),
    ]);
  };

  const commit = useMutation({
    mutationFn: takeout.commit,
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const undo = useMutation({
    mutationFn: (id: number) => historyUndoImport(id),
    onSuccess: async () => {
      setError(null);
      await invalidate();
    },
    onError: (err) => setError(errorMessage(err)),
    onSettled: () => setArmedUndo(null),
  });

  const pickFile = async () => {
    setError(null);
    setPicking(true);
    try {
      const picked = await historyPickTakeout();
      if (picked) takeout.show(picked);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPicking(false);
    }
  };

  const formatDate = (ms: number | null) =>
    ms === null
      ? ""
      : new Date(ms).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        });

  const list = imports.data ?? [];

  return (
    <div className="flex flex-col">
      <Row
        label="Import listening history"
        action
        description={
          saved
            ? "Load past YouTube Music plays from a Google Takeout watch-history.json or ZIP file. Plain YouTube videos and ads are skipped."
            : "The history file could not be opened, so an import would be lost when you quit. The log has the details."
        }
        control={
          <Button
            variant="outline"
            disabled={!saved || picking || commit.isPending}
            onClick={() => void pickFile()}
          >
            <IconUpload />
            {picking ? "Reading..." : "Choose file"}
          </Button>
        }
      />

      <div className="px-4 pb-3">
        <button
          type="button"
          aria-expanded={showHelp}
          onClick={() => setShowHelp((open) => !open)}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          {showHelp ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          How to export your YouTube Music history
        </button>

        {showHelp && (
          <div className="mt-2 flex flex-col gap-2 rounded-lg bg-secondary/40 p-3 text-xs text-muted-foreground">
            <ol className="flex list-decimal flex-col gap-1 pl-4">
              <li>
                Open Google Takeout, click <span className="text-foreground">Deselect all</span>,
                then tick only <span className="text-foreground">YouTube and YouTube Music</span>.
              </li>
              <li>
                Click <span className="text-foreground">Multiple formats</span> and change{" "}
                <span className="text-foreground">History</span> from HTML to{" "}
                <span className="text-foreground">JSON</span>.
              </li>
              <li>
                Click <span className="text-foreground">All YouTube data included</span>, deselect
                all, and tick only <span className="text-foreground">history</span> so the export
                stays small and fast.
              </li>
              <li>
                Click <span className="text-foreground">Next step</span> and{" "}
                <span className="text-foreground">Create export</span>, then choose the downloaded
                ZIP or <span className="text-foreground">watch-history.json</span> above.
              </li>
            </ol>
            <div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void openUrl("https://takeout.google.com/")}
              >
                <IconExternalLink />
                Open Google Takeout
              </Button>
            </div>
          </div>
        )}
      </div>

      {error && <p className="px-4 pb-3 text-xs text-destructive">{error}</p>}

      {preview && (
        <div className="mx-4 mb-3 flex flex-col gap-2 rounded-lg border border-border/70 bg-secondary/50 p-3 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">{preview.fileName}</span>
            {preview.earliestAt !== null && preview.latestAt !== null && (
              <span className="text-xs text-muted-foreground">
                {formatDate(preview.earliestAt)} to {formatDate(preview.latestAt)}
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Found {preview.musicPlays.toLocaleString()} YouTube Music plays across{" "}
            {preview.uniqueSongs.toLocaleString()} songs (estimated ~
            {preview.newPlays.toLocaleString()} new, {preview.alreadyPresent.toLocaleString()}{" "}
            already in history). Skipped {preview.skippedNonMusic.toLocaleString()} non-music,{" "}
            {preview.skippedAds.toLocaleString()} ads, and {preview.skippedRemoved.toLocaleString()}{" "}
            removed entries.
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={commit.isPending} onClick={takeout.cancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={commit.isPending || preview.newPlays === 0}
              onClick={() => commit.mutate(preview.token)}
            >
              {commit.isPending
                ? "Importing..."
                : `Import ~${preview.newPlays.toLocaleString()} plays`}
            </Button>
          </div>
        </div>
      )}

      {list.length > 0 && (
        <ul className="mx-4 mb-3 flex flex-col gap-1.5">
          {list.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-md bg-secondary/40 px-3 py-1.5 text-xs"
            >
              <span className="min-w-0 truncate text-muted-foreground">
                <span className="text-foreground">{item.fileName}</span> ·{" "}
                {item.plays.toLocaleString()} plays · imported {formatDate(item.importedAt)}
              </span>
              <Button
                size="xs"
                variant={armedUndo === item.id ? "destructive" : "ghost"}
                disabled={undo.isPending}
                onClick={() =>
                  armedUndo === item.id ? undo.mutate(item.id) : setArmedUndo(item.id)
                }
              >
                {armedUndo === item.id ? "Confirm undo" : "Undo"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Empties the listening history Recap reads. The first click arms the button
 * and the second, within a few seconds, clears.
 */
function ClearListeningHistoryRow() {
  const saved = useHistorySaved();
  const [armed, setArmed] = useState(false);
  const clear = useMutation({
    mutationFn: historyClear,
    onError: (error) => console.error("could not clear the listening history", error),
    onSettled: () => {
      setArmed(false);
      // After a failure too: the plays can be gone with only the clean-up left.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["recap"] }),
        queryClient.invalidateQueries({ queryKey: ["match-review"] }),
        queryClient.invalidateQueries({ queryKey: ["match-review-count"] }),
        queryClient.invalidateQueries({ queryKey: ["history-imports"] }),
      ]);
    },
  });
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Row
      label="Clear listening history"
      action
      description={
        !saved ? (
          "The history file could not be opened, so it can't be cleared. The log has the details."
        ) : clear.isError ? (
          <span role="alert" className="text-destructive">
            Clearing did not finish: {errorMessage(clear.error)}
          </span>
        ) : clear.isSuccess ? (
          "Cleared. Recap starts again from the next song."
        ) : (
          "Forgets every song on this device. Your YouTube history stays."
        )
      }
      control={
        <Button
          variant={armed ? "destructive" : "outline"}
          disabled={!saved || clear.isPending}
          onClick={() => (armed ? clear.mutate() : setArmed(true))}
        >
          <IconTrash />
          {armed ? "Clear for good" : "Clear"}
        </Button>
      }
    />
  );
}

/**
 * Every cache the app keeps, with the artwork's size and a way to empty them
 * all, so the app fetches and draws as on a cold start.
 */
function CacheRow() {
  const [size, setSize] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    cacheSize()
      .then(setSize)
      .catch((error: unknown) => console.warn("could not read the cache size", error));
  }, []);
  const clear = () => {
    setClearing(true);
    clearBrowseCache();
    clearSongYears();
    cacheClear()
      .catch((error: unknown) => console.warn("could not clear the cache", error))
      .then(cacheSize)
      .then(setSize)
      .catch((error: unknown) => console.warn("could not read the cache size", error))
      .finally(() => setClearing(false));
  };
  return (
    <Row
      label="Cache"
      action
      description={cacheDescription(size)}
      control={
        <Button variant="outline" disabled={clearing} onClick={clear}>
          <IconTrash />
          Clear
        </Button>
      }
    />
  );
}

function cacheDescription(bytes: number | null): string {
  const kept = "Sign-in, settings and history stay.";
  const memory = "the pages and song years kept in memory this session";
  if (bytes === 0) return `No album art on disk yet. Clearing still empties ${memory}. ${kept}`;
  const what = `album art and thumbnails kept on this computer. Clearing deletes them, along with ${memory}. ${kept}`;
  if (bytes === null) return `The ${what}`;
  const mb = bytes / (1024 * 1024);
  const size =
    mb >= 10 ? `${Math.round(mb)} MB` : mb >= 0.1 ? `${mb.toFixed(1)} MB` : "Under 0.1 MB";
  return `${size} of ${what}`;
}

function useBrowsers(enabled: boolean): Browser[] {
  const [browsers, setBrowsers] = useState<Browser[]>([]);
  useEffect(() => {
    if (!enabled) return;
    accountBrowsers()
      .then(setBrowsers)
      .catch((error: unknown) => console.warn("could not list browsers", error));
  }, [enabled]);
  return browsers;
}

const REPOSITORY = "https://github.com/TonybynMp4/yMusic";

function usePlatform(): PlatformSummary | null {
  const [summary, setSummary] = useState<PlatformSummary | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    platformSummary()
      .then(setSummary)
      .catch((error: unknown) => console.warn("could not read the platform summary", error));
  }, []);
  return summary;
}

/** Null until mpv lists them, and for good if it can't. */
function useAudioDevices(): AudioDevice[] | null {
  const [devices, setDevices] = useState<AudioDevice[] | null>(null);
  useEffect(() => {
    playerAudioDevices()
      .then(setDevices)
      .catch((error: unknown) => console.warn("could not list audio devices", error));
  }, []);
  return devices;
}

/**
 * The system default first, then each device. A saved device that is not
 * plugged in stays listed, so the choice still reads as what was picked.
 * Without a list it can't be told apart from one that is.
 */
function deviceOptions(devices: AudioDevice[] | null, saved: string) {
  const options = [
    { value: "auto", label: "System default" },
    ...(devices ?? []).map((device) => ({ value: device.name, label: device.description })),
  ];
  if (!options.some((option) => option.value === saved)) {
    options.push({
      value: saved,
      label: devices === null ? "Saved device" : "Disconnected device",
    });
  }
  return options;
}

/** A setting with a few named values. */
function Choice<T extends string>(props: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <Select
      items={props.options}
      value={props.value}
      onValueChange={(value) => value !== null && props.onChange(value)}
    >
      <SelectTrigger className={props.className ?? "w-40"}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="mb-1 text-lg font-semibold">{title}</h2>
      <div className="flex flex-col divide-y rounded-lg border bg-card">{children}</div>
    </section>
  );
}

/**
 * A setting: what it is on the left, its control on the right. A label, so
 * clicking the text flips a switch, unless `action` says the control is a
 * button, which a stray click on the text must not press.
 */
function Row(props: {
  label: string;
  description?: ReactNode;
  control: ReactNode;
  action?: boolean;
}) {
  const Element = props.action ? "div" : "label";
  return (
    <Element className="flex items-center gap-6 px-4 py-3">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm">{props.label}</span>
        {props.description && (
          <span className="text-xs text-muted-foreground">{props.description}</span>
        )}
      </span>
      {props.control}
    </Element>
  );
}
