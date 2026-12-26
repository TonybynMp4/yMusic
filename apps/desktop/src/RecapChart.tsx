import { type KeyboardEvent, memo, type ReactNode, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconChartArea, IconChartBar } from "@tabler/icons-react";
import { historyChart } from "@ymusic/ipc";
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
  formatMinutes,
  hourBars,
  recapQueryDefaults,
} from "./recap.ts";
import { LOADING_AFTER_MS, useDelayed } from "./RecapParts.tsx";
import { useMediaQuery } from "./useMediaQuery.ts";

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
 * play refreshes it too. Memoized, as the app renders again with every step of
 * the volume and Recharts lays every bar out again.
 */
export const RecapChart = memo(function RecapChart(props: {
  controls: ChartControls;
  onControls: (controls: ChartControls) => void;
  now: Date;
  /** When the history starts, which decides whether all time goes by month or by year. */
  firstListenAt: number | null;
}) {
  const { controls, now, firstListenAt } = props;
  const set = (change: Partial<ChartControls>) => props.onControls({ ...controls, ...change });
  const read = useQuery({
    ...recapQueryDefaults,
    // Only all time depends on when the history starts.
    queryKey: ["recap", "chart", controls.range, controls.range === "all" ? firstListenAt : null],
    queryFn: async () => ({
      range: controls.range,
      firstListenAt,
      chart: await historyChart(chartRangeOf(controls.range, now, firstListenAt)),
    }),
  });
  const loading = useDelayed(read.isPlaceholderData, LOADING_AFTER_MS);
  const data = read.data;
  // Laid out by the range the data is for, which lags the one picked while the
  // next loads.
  const bars = useMemo(() => {
    if (data === undefined) return null;
    return controls.series === "hours"
      ? hourBars(data.chart.hours)
      : chartBars(data.range, data.chart.buckets, now, data.firstListenAt);
  }, [data, controls.series, now]);

  return (
    <section
      aria-label="Listening over time"
      className="col-span-12 flex min-w-0 flex-col gap-4 rounded-xl bg-card p-4"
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
            options={CHART_RANGES}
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
      ) : bars === null ? (
        <Skeleton className="h-56 w-full rounded-lg bg-background/60" />
      ) : bars.every((bar) => bar.listenedMs === 0) ? (
        <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">
          Nothing heard in this time.
        </p>
      ) : (
        <Plot bars={bars} style={controls.style} />
      )}
    </section>
  );
});

function tooltipValue(value: unknown): ReactNode {
  return <span className="font-medium tabular-nums">{formatMinutes(Number(value))}</span>;
}

function Plot(props: { bars: readonly Bar[]; style: ChartControls["style"] }) {
  const axis = useMemo(
    () => axisFor(props.bars.reduce((most, b) => Math.max(most, b.listenedMs), 0)),
    [props.bars],
  );
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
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
  options: readonly { value: T; label: ReactNode; title?: string }[];
  /** Shows a spinner in the picked option while its data loads. */
  busy?: boolean;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = props.options.length;
    const current = props.options.findIndex((o) => o.value === props.value);
    const targets: Record<string, number> = {
      ArrowRight: current + 1,
      ArrowDown: current + 1,
      ArrowLeft: current - 1,
      ArrowUp: current - 1,
      Home: 0,
      End: count - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    // The arrows wrap around at either end.
    const next = (target + count) % count;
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
