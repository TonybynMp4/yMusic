import { IconDownload, IconInfoCircle, IconTrash, IconX } from "@tabler/icons-react";
import type { MatcherStatus } from "@ymusic/ipc";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** What the account switch sends, since Settings says the history stays here. */
const ACCOUNT_DETAILS =
  "Asks YouTube which song a video belongs to. This sends the ids of the videos you look up with your account. Searches stay signed out.";

function formatMb(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

export function ModelPanel(props: {
  modelStatus: MatcherStatus | undefined;
  modelError: string | null;
  batchRunning: boolean;
  signedIn: boolean;
  useAccountCounterpart: boolean;
  onToggleAccountCounterpart: (next: boolean) => void;
  onDownload: () => void;
  onCancelDownload: () => void;
  onRemove: () => void;
}) {
  const { modelStatus } = props;
  const downloadPct =
    modelStatus && modelStatus.totalBytes > 0
      ? Math.min(100, Math.round((modelStatus.downloadedBytes / modelStatus.totalBytes) * 100))
      : 0;

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-secondary/60 px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 text-muted-foreground">
          {modelStatus?.downloading ? (
            <span className="flex items-center gap-2 text-foreground">
              <Spinner className="size-3.5" />
              Downloading Laya Multilingual ({formatMb(modelStatus.downloadedBytes)} /{" "}
              {formatMb(modelStatus.totalBytes)}, {downloadPct}%)
            </span>
          ) : modelStatus?.installed ? (
            <span className="text-foreground">
              On-device matcher installed (Laya Multilingual, {formatMb(modelStatus.sizeBytes)}
              ): highlights the likely song when you search.
            </span>
          ) : (
            <span>
              Optional on-device matcher (Laya Multilingual, ~681 MB): highlights the likely song
              automatically when you search.
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {modelStatus?.downloading ? (
            <Button size="xs" variant="ghost" onClick={props.onCancelDownload}>
              <IconX />
              Cancel
            </Button>
          ) : modelStatus?.installed ? (
            modelStatus.customDir ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="text-[11px] text-muted-foreground">Custom model path</span>
                  }
                />
                <TooltipContent>
                  Loaded from YMUSIC_MATCHER_MODEL_DIR; remove manually if no longer needed.
                </TooltipContent>
              </Tooltip>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={props.batchRunning}
                onClick={props.onRemove}
              >
                <IconTrash />
                Remove model
              </Button>
            )
          ) : (
            <Button size="xs" variant="outline" onClick={props.onDownload}>
              <IconDownload />
              Download model
            </Button>
          )}
        </div>
      </div>

      {modelStatus?.downloading && (
        <div
          role="progressbar"
          aria-label="Model download progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={downloadPct}
          className="h-1.5 w-full overflow-hidden rounded-full bg-background/60"
        >
          <div className="h-full bg-primary transition-all" style={{ width: `${downloadPct}%` }} />
        </div>
      )}

      {(props.modelError || modelStatus?.error) && (
        <p className="text-xs text-destructive">{props.modelError ?? modelStatus?.error}</p>
      )}

      {props.signedIn && (
        <div className="flex items-center gap-1 border-t border-border/50 pt-2 text-muted-foreground">
          <label htmlFor="account-counterpart">Use my account for better matches</label>
          <Tooltip>
            <TooltipTrigger
              aria-label={ACCOUNT_DETAILS}
              className="rounded p-0.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <IconInfoCircle size={14} />
            </TooltipTrigger>
            <TooltipContent>{ACCOUNT_DETAILS}</TooltipContent>
          </Tooltip>
          <Switch
            id="account-counterpart"
            className="ml-auto"
            checked={props.useAccountCounterpart}
            onCheckedChange={props.onToggleAccountCounterpart}
          />
        </div>
      )}
    </div>
  );
}
