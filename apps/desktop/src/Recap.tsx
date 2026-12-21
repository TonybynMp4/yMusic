import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { historyRecap, isTauri } from "@ymusic/ipc";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { BrowseActions } from "./Browse.tsx";
import { type Period, periodKey, periodLabel, periods, rangeOf } from "./recap.ts";
import { RecapLayoutView, RecapSkeleton } from "./RecapLayouts.tsx";
import { useRecapPreview } from "./recapPreview.ts";

/** How many songs, artists and albums each top list holds. */
const TOP = 10;

/** How long a period may take to load before the page says it is loading. */
const LOADING_AFTER_MS = 150;

/**
 * The listening history on this device, summed up for any stretch of time:
 * what you heard most, who, and when. YouTube Music only shows its Recap once
 * a year and never sees local files; this one counts both, all year round.
 */
export function RecapView(props: { actions: BrowseActions; keepingHistory: boolean }) {
  const [period, setPeriod] = useState<Period>({ kind: "days", days: 30 });
  // Fixed for the page's life, so the ranges and chart agree with each other.
  const [now] = useState(() => new Date());
  const recap = useQuery({
    queryKey: ["recap", periodKey(period)],
    queryFn: async () => ({ period, summary: await historyRecap(rangeOf(period, now, TOP)) }),
    // The last period stays up until the new one is read, so nothing jumps.
    placeholderData: keepPreviousData,
    enabled: isTauri,
    // A period read once stays good while the page is open: the end of a play
    // and clearing the history invalidate "recap". Opening the page again
    // reads afresh, since its `now` has moved on.
    staleTime: Infinity,
    refetchOnMount: "always",
  });
  const data = recap.data?.summary;
  // The period `data` is for, which lags the chip picked while the next loads.
  const shown = recap.data?.period ?? period;
  const choices = periods(now, data?.firstListenAt ?? null);
  const preview = useRecapPreview();
  const loading = useDelayed(recap.isPlaceholderData, LOADING_AFTER_MS);

  return (
    <div className="flex flex-col gap-8 px-3 pt-2 pb-6">
      <header className="flex flex-col gap-3">
        <h1 className="text-2xl font-bold">Recap</h1>
        <div className="flex flex-wrap items-center gap-2">
          {choices.map((choice) => {
            const key = periodKey(choice);
            const active = key === periodKey(period);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setPeriod(choice)}
                className={cn(
                  "h-8 rounded-lg px-3 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-foreground text-background"
                    : "bg-secondary text-foreground hover:bg-accent",
                )}
              >
                {active && loading && preview.loading === "chip" && (
                  <Spinner size={14} label="Loading" className="-ml-0.5 mr-1.5 inline" />
                )}
                {periodLabel(choice)}
              </button>
            );
          })}
        </div>
        {preview.loading === "bar" && (
          <div className="relative h-0.5 overflow-hidden rounded-full" aria-hidden>
            {loading && (
              <div className="recap-progress absolute inset-y-0 left-0 w-2/5 rounded-full bg-brand" />
            )}
          </div>
        )}
      </header>

      {!props.keepingHistory && (
        <p className="text-sm text-muted-foreground">
          The listening history is off in Settings, so new songs are not counted.
        </p>
      )}

      {recap.isError ? (
        <Empty text="Recap could not be read. The log has the details." />
      ) : data === undefined ? (
        <RecapSkeleton layout={preview.layout} />
      ) : loading && preview.loading === "skeleton" ? (
        <div aria-busy>
          <RecapSkeleton layout={preview.layout} />
        </div>
      ) : data.listens === 0 && data.listenedMs === 0 ? (
        <Empty
          text={`Nothing heard ${shown.kind === "all" ? "yet" : "in this time"}. A song counts once you have heard half of it, or four minutes.`}
        />
      ) : (
        <div
          aria-busy={recap.isPlaceholderData}
          className={cn(
            "flex flex-col gap-8 transition-opacity",
            loading && preview.loading === "fade" && "pointer-events-none opacity-50",
          )}
        >
          <RecapLayoutView
            layout={preview.layout}
            recap={data}
            period={shown}
            now={now}
            actions={props.actions}
            animationKey={periodKey(shown)}
          />
        </div>
      )}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="px-3 py-24 text-center text-sm text-muted-foreground">{text}</p>;
}

/** `value`, but true only once it has stayed true for `ms`. */
function useDelayed(value: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!value) return;
    const timer = setTimeout(() => setLate(true), ms);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [value, ms]);
  return value && late;
}
