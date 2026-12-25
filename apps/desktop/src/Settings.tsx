import { type ReactNode, useEffect, useState } from "react";
import type { AudioQuality } from "@ymusic/core";
import {
  accountBrowsers,
  type AudioDevice,
  type Browser,
  autostartGet,
  autostartSet,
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
  IconExternalLink,
  IconFolderOpen,
  IconFolderPlus,
  IconLogout,
  IconRefresh,
  IconTrash,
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
import type { AccountState } from "./useAccount.ts";
import { searchHistoryIn } from "./useSearchHistory.ts";
import type { LocalLibrary } from "./useLocalLibrary.ts";
import {
  type Cache,
  clearCache,
  clearEveryCache,
  diskUse,
  idlePageCount,
  streamCount,
  useCacheCount,
} from "./caches.ts";
import { formatBytes, plural } from "./format.ts";
import { queryClient } from "./query.ts";
import { errorMessage } from "./errors.ts";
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

      {isTauri && <CacheSection library={library} />}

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
    meta: { page: false },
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
 * Each cache with how much it holds and a button to empty it, off when there
 * is nothing to empty. Clear all leaves the covers of local files alone, since
 * they come from the user's own files and only a scan writes them.
 */
function CacheSection({ library }: { library: LocalLibrary }) {
  const disk = useQuery({
    queryKey: ["disk-use"],
    meta: { page: false },
    queryFn: () =>
      diskUse().catch((error: unknown) => {
        console.warn("could not read the cache sizes", error);
        throw error;
      }),
    staleTime: 0,
  });
  const reread = () => queryClient.invalidateQueries({ queryKey: ["disk-use"] });
  const clearing = useMutation({
    mutationFn: (cache: Cache | "all") => (cache === "all" ? clearEveryCache() : clearCache(cache)),
    onError: (error) => console.warn("could not clear the cache", error),
    // Pages are only in memory, so the sizes on disk stay as they are.
    onSettled: (_data, _error, cache) => (cache === "pages" ? undefined : reread()),
  });
  const [rebuildError, setRebuildError] = useState<string | null>(null);
  const rebuild = async () => {
    setRebuildError(null);
    setRebuildError(await library.rebuildArt());
    void reread();
  };
  const pages = useCacheCount(idlePageCount);
  const streams = useCacheCount(streamCount);
  const use = disk.data;
  // Null while the sizes are unknown, which leaves the buttons on.
  const artwork = use ? use.artworkBytes + (use.webviewBytes ?? 0) : null;
  const script = use ? use.playerScriptBytes : null;
  const covers = use ? use.localArtBytes : null;
  const playback = script === 0 ? streams : script;
  const total = use
    ? `${formatBytes(use.artworkBytes + (use.webviewBytes ?? 0) + use.playerScriptBytes + use.localArtBytes)} on disk. `
    : "";

  const failed = (cache: Cache | "all") =>
    clearing.error && clearing.variables === cache
      ? `Could not clear: ${errorMessage(clearing.error)}`
      : null;
  const clearRow = (cache: Cache) => ({
    error: failed(cache),
    busy: clearing.isPending,
    onClick: () => clearing.mutate(cache),
  });

  return (
    <Section
      title="Cache"
      description={
        failed("all") ??
        `${total}Clearing keeps your sign-in, settings, queue, ratings and history.`
      }
      action={
        <Button
          variant="outline"
          disabled={(artwork === 0 && pages === 0 && playback === 0) || clearing.isPending}
          onClick={() => clearing.mutate("all")}
        >
          <IconTrash />
          Clear all
        </Button>
      }
    >
      <CacheRow
        {...clearRow("artwork")}
        label="Artwork"
        amount={sizeText(artwork)}
        empty={artwork === 0}
        description={`Album art and thumbnails from YouTube${use ? `, up to ${formatBytes(use.artworkCapBytes)}` : ""}.${use?.webviewBytes ? " The size includes the webview's own cache." : ""}`}
      />
      <CacheRow
        {...clearRow("pages")}
        label="Pages and lists"
        amount={pages === 0 ? "Empty" : plural(pages, "item")}
        empty={pages === 0}
        description="Pages, searches and song details you've opened, in memory until yMusic closes."
      />
      <CacheRow
        {...clearRow("playback")}
        label="Playback"
        amount={script === 0 && streams > 0 ? plural(streams, "item") : sizeText(script)}
        empty={playback === 0}
        description="Stream addresses and YouTube's player script. Clear if songs won't start."
      />
      {(library.folders.length > 0 || (covers ?? 0) > 0) && (
        <CacheRow
          rebuild
          label="Local file covers"
          amount={sizeText(covers)}
          empty={covers === 0}
          busy={library.loading}
          description="Copied from your music files. Rebuild reads them again. Clear all leaves them."
          error={rebuildError && `Could not rebuild: ${rebuildError}`}
          onClick={() => void rebuild()}
        />
      )}
    </Section>
  );
}

/** A cache, how much it holds, and the button that empties or rebuilds it. */
function CacheRow(props: {
  label: string;
  amount: string;
  description: string;
  /** Shown in place of the description. */
  error?: string | null;
  empty: boolean;
  busy: boolean;
  rebuild?: boolean;
  onClick: () => void;
}) {
  const verb = props.rebuild ? "Rebuild" : "Clear";
  return (
    <Row
      label={props.label}
      action
      description={props.error ?? props.description}
      control={
        <>
          <span className="shrink-0 text-right text-sm font-medium whitespace-nowrap tabular-nums">
            {props.amount}
          </span>
          <Button
            variant="outline"
            className="w-24"
            aria-label={`${verb} ${props.label.toLowerCase()}`}
            disabled={props.empty || props.busy}
            onClick={props.onClick}
          >
            {props.rebuild ? <IconRefresh /> : <IconTrash />}
            {verb}
          </Button>
        </>
      }
    />
  );
}

/** Blank until the size is known. */
function sizeText(bytes: number | null): string {
  if (bytes === null) return "";
  return bytes === 0 ? "Empty" : formatBytes(bytes);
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

/** `action` sits across from the title, for a button that acts on the whole section. */
function Section(props: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <div className="mb-1 flex items-end gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-lg font-semibold">{props.title}</h2>
          {props.description && (
            <p className="text-xs text-muted-foreground">{props.description}</p>
          )}
        </div>
        {props.action}
      </div>
      <div className="flex flex-col divide-y rounded-lg border bg-card">{props.children}</div>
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
