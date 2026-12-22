import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { IconChartArea, IconChartBar } from "@tabler/icons-react";
import { historyChart, isTauri } from "@ymusic/ipc";
import {
  Area,
  AreaChart,
  Bar as RechartsBar,
  BarChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";

import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  axisFor,
  type Bar,
  CHART_RANGES,
  type ChartRange,
  chartBars,
  chartRangeOf,
  chartBucket,
  formatMinutes,
  hourBars,
} from "./recap.ts";
import { LOADING_AFTER_MS, useDelayed } from "./RecapParts.tsx";

/** What the chart shows, kept by the page so a new period doesn't reset it. */
export interface ChartControls {
  range: ChartRange;
  series: "time" | "hours";
  style: "bars" | "area";
}

export const DEFAULT_CHART: ChartControls = { range: "month", series: "time", style: "bars" };

const CONFIG = {
  listenedMs: { label: "Listened", color: "var(--foreground)" },
} satisfies ChartConfig;

/**
 * The listening chart in a card of its own, with its own timeframe apart from
 * the page's period: over time or by hour of the day, as bars or an area,
 * with a y axis in minutes or hours and the exact figure on hover. It reads
 * its range through the same "recap" query key as the page, so the end of a
 * play refreshes it too.
 */
export function RecapChart(props: {
  controls: ChartControls;
  onControls: (controls: ChartControls) => void;
  now: Date;
  /** When the history starts, which decides whether all time goes by month or by year. */
  firstListenAt: number | null;
  className?: string | undefined;
}) {
  const { controls, now, firstListenAt } = props;
  const bucket = chartBucket(controls.range, now, firstListenAt);
  const set = (change: Partial<ChartControls>) => props.onControls({ ...controls, ...change });
  const read = useQuery({
    queryKey: ["recap", "chart", controls.range, bucket],
    queryFn: () => historyChart(chartRangeOf(controls.range, now, firstListenAt)),
    placeholderData: keepPreviousData,
    enabled: isTauri,
    staleTime: Infinity,
    refetchOnMount: "always",
  });
  const loading = useDelayed(read.isPlaceholderData, LOADING_AFTER_MS);
  const data = read.data;
  const bars = useMemo(() => {
    // While the next range loads, the plot keeps the bars it last drew.
    if (data === undefined || read.isPlaceholderData) return null;
    return controls.series === "hours"
      ? hourBars(data.hours)
      : chartBars(controls.range, data.buckets, now, firstListenAt);
  }, [data, read.isPlaceholderData, controls.range, controls.series, now, firstListenAt]);
  const shown = useLastDefined(bars);

  return (
    <section
      aria-label="Listening over time"
      className={cn("flex min-w-0 flex-col gap-4 rounded-xl bg-card p-4", props.className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="What the chart shows"
          value={controls.series}
          onChange={(series) => set({ series })}
          options={[
            { value: "time", label: "Over time" },
            { value: "hours", label: "Time of day" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Chart timeframe"
            value={controls.range}
            onChange={(range) => set({ range })}
            busy={loading}
            options={CHART_RANGES.map((r) => ({ value: r.value, label: r.label }))}
          />
          <Segmented
            label="Chart style"
            value={controls.style}
            onChange={(style) => set({ style })}
            options={[
              { value: "bars", label: <IconChartBar size={16} />, title: "Bars" },
              { value: "area", label: <IconChartArea size={16} />, title: "Area" },
            ]}
          />
        </div>
      </div>
      {read.isError ? (
        <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">
          The chart could not be read.
        </p>
      ) : shown === null ? (
        <Skeleton className="h-56 w-full rounded-lg bg-background/60" />
      ) : shown.every((bar) => bar.listenedMs === 0) ? (
        <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">
          Nothing heard in this time.
        </p>
      ) : (
        <Plot bars={shown} style={controls.style} />
      )}
    </section>
  );
}

/** `value`, or the last one that wasn't null, so the plot never blanks. */
function useLastDefined<T>(value: T | null): T | null {
  const [last, setLast] = useState<T | null>(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
}

function tooltipValue(value: unknown): ReactNode {
  return <span className="font-medium tabular-nums">{formatMinutes(Number(value))}</span>;
}

function Plot(props: { bars: readonly Bar[]; style: ChartControls["style"] }) {
  const axis = useMemo(
    () => axisFor(props.bars.reduce((most, b) => Math.max(most, b.listenedMs), 0)),
    [props.bars],
  );
  const reduced = useMemo(() => matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const data = props.bars.map((bar, index) => ({ ...bar, index }));
  const label = (index: number) => props.bars[index]?.label ?? "";
  const common = {
    data,
    margin: { top: 8, right: 20, left: 0, bottom: 0 },
    accessibilityLayer: true,
  };
  const grid = <CartesianGrid vertical={false} strokeDasharray="3 3" />;
  const xAxis = (
    <XAxis
      dataKey="index"
      // Only the labelled bars are ticks: an empty label still counts as one,
      // and would push out the labels beside it. Recharts measures the rest and
      // drops those that would overlap, which a narrow window needs.
      ticks={props.bars.flatMap((bar, index) => (bar.label ? [index] : []))}
      tickFormatter={label}
      interval="preserveEnd"
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      minTickGap={8}
    />
  );
  const yAxis = (
    <YAxis
      ticks={axis.ticks}
      domain={[0, axis.top]}
      tickFormatter={axis.format}
      tickLine={false}
      axisLine={false}
      // Sized from the labels: a fixed width cut "150 min" off in a wide font.
      width="auto"
    />
  );
  const tooltip = (
    <ChartTooltip
      cursor={props.style === "bars" ? { fill: "var(--foreground)", fillOpacity: 0.08 } : true}
      content={
        <ChartTooltipContent
          hideIndicator
          labelFormatter={(_, payload) => (payload[0]?.payload as Bar | undefined)?.title}
          formatter={tooltipValue}
        />
      }
    />
  );

  return (
    <ChartContainer config={CONFIG} className="aspect-auto h-56 w-full">
      {props.style === "bars" ? (
        <BarChart {...common}>
          {grid}
          {xAxis}
          {yAxis}
          {tooltip}
          <RechartsBar
            dataKey="listenedMs"
            fill="var(--color-listenedMs)"
            fillOpacity={0.75}
            radius={[3, 3, 0, 0]}
            maxBarSize={56}
            isAnimationActive={!reduced}
          />
        </BarChart>
      ) : (
        <AreaChart {...common}>
          <defs>
            <linearGradient id="recap-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-listenedMs)" stopOpacity={0.45} />
              <stop offset="100%" stopColor="var(--color-listenedMs)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          {grid}
          {xAxis}
          {yAxis}
          {tooltip}
          <Area
            dataKey="listenedMs"
            type="monotone"
            stroke="var(--color-listenedMs)"
            strokeWidth={2}
            fill="url(#recap-area)"
            activeDot={{ r: 4 }}
            isAnimationActive={!reduced}
          />
        </AreaChart>
      )}
    </ChartContainer>
  );
}

/**
 * A choice of one, as a radio group: Tab reaches the picked option, and the
 * arrow keys, Home and End move the choice, as the ARIA pattern has it.
 */
function Segmented<T extends string>(props: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
  /** Shows a spinner in the picked option while its data loads. */
  busy?: boolean;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = props.options.length;
    const current = props.options.findIndex((o) => o.value === props.value);
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (current + 1) % count
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (current - 1 + count) % count
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    props.onChange(props.options[next]!.value);
    buttons.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      onKeyDown={onKeyDown}
      className="flex rounded-lg bg-background p-0.5"
    >
      {props.options.map((option, index) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            aria-label={option.title}
            title={option.title}
            onClick={() => props.onChange(option.value)}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active && props.busy && <Spinner size={12} label="Loading" />}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
