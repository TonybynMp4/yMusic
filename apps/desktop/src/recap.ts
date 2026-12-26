import {
  type Bucket,
  historySaved,
  isTauri,
  type RecapBucket,
  type RecapChartRange,
  type RecapRange,
} from "@ymusic/ipc";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

const DAY_MS = 86_400_000;

/** How the page and its chart read the history. */
export const recapQueryDefaults = {
  // The last period stays up until the new one is read, so nothing jumps.
  placeholderData: keepPreviousData,
  enabled: isTauri,
  // A period read once stays good while the page is open: the end of a play
  // and clearing the history invalidate "recap". Opening the page again
  // reads afresh, since its `now` has moved on.
  staleTime: Infinity,
  refetchOnMount: "always",
} as const;

/**
 * Whether the history is kept in its file, assumed so until Rust answers. It is
 * settled when the app starts, so it is read once.
 */
export function useHistorySaved(): boolean {
  const saved = useQuery({
    queryKey: ["history-saved"],
    queryFn: historySaved,
    enabled: isTauri,
    staleTime: Infinity,
  });
  return saved.data ?? true;
}

/** What Recap covers: the last few days, a calendar year, or everything. */
export type Period =
  | { kind: "days"; days: number }
  | { kind: "year"; year: number }
  | { kind: "all" };

export function periodKey(period: Period): string {
  switch (period.kind) {
    case "days":
      return `days:${period.days}`;
    case "year":
      return `year:${period.year}`;
    case "all":
      return "all";
  }
}

export function periodLabel(period: Period): string {
  switch (period.kind) {
    case "days":
      return `Last ${period.days} days`;
    case "year":
      return String(period.year);
    case "all":
      return "All time";
  }
}

/**
 * The periods to offer: the last week and month, each year from the first
 * listen to this one, newest first, and all time.
 */
export function periods(now: Date, firstListenAt: number | null): Period[] {
  const thisYear = now.getFullYear();
  const firstYear = firstListenAt === null ? thisYear : new Date(firstListenAt).getFullYear();
  const years: Period[] = [];
  for (let year = thisYear; year >= Math.min(firstYear, thisYear); year--) {
    years.push({ kind: "year", year });
  }
  return [{ kind: "days", days: 7 }, { kind: "days", days: 30 }, ...years, { kind: "all" }];
}

/** The range Rust reads for `period`, in the local time zone. */
export function rangeOf(period: Period, now: Date, limit: number): RecapRange {
  const open = Number.MAX_SAFE_INTEGER;
  switch (period.kind) {
    case "days": {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const from = new Date(today);
      from.setDate(today.getDate() - (period.days - 1));
      return { from: from.getTime(), to: open, limit };
    }
    case "year":
      return {
        from: new Date(period.year, 0, 1).getTime(),
        to: new Date(period.year + 1, 0, 1).getTime(),

        limit,
      };
    case "all":
      return { from: 0, to: open, limit };
  }
}

/** One bar of the listening chart. */
export interface Bar {
  label: string;
  /** Spelled out, for the tooltip and screen readers. */
  title: string;
  listenedMs: number;
}

const SHORT_DAY = new Intl.DateTimeFormat(undefined, { weekday: "narrow", timeZone: "UTC" });
const SHORT_DATE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const LONG_DAY = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const SHORT_MONTH = new Intl.DateTimeFormat(undefined, { month: "narrow", timeZone: "UTC" });
const ABBR_MONTH = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const LONG_MONTH = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** What the chart covers, picked in its own card apart from the page's period. */
export type ChartRange = "week" | "month" | "year" | "all";

export const CHART_RANGES: readonly { value: ChartRange; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All time" },
];

/** Past this many months, all time is drawn a year a bar instead of a month. */
const MONTHS_BEFORE_YEARS = 24;

/**
 * How Rust adds the chart's time up: by day for a week or a month, by month
 * for the year, and for all time by month, or by year once the history is
 * more than two years of months. Before the start of the history is known,
 * all time goes by month.
 */
function chartBucket(range: ChartRange, now: Date, firstListenAt: number | null): Bucket {
  switch (range) {
    case "week":
    case "month":
      return "day";
    case "year":
      return "month";
    case "all":
      return monthsSince(firstListenAt, now) <= MONTHS_BEFORE_YEARS ? "month" : "year";
  }
}

/** Months from the one `from` falls in to this one, both counted. */
function monthsSince(from: number | null, now: Date): number {
  if (from === null) return 1;
  const first = new Date(from);
  return (now.getFullYear() - first.getFullYear()) * 12 + now.getMonth() - first.getMonth() + 1;
}

/**
 * The range Rust reads for the chart: the last 7 or 30 days, the last twelve
 * months including this one, or everything, added up by `chartBucket`.
 */
export function chartRangeOf(
  range: ChartRange,
  now: Date,
  firstListenAt: number | null,
): RecapChartRange {
  const open = Number.MAX_SAFE_INTEGER;
  const bucket = chartBucket(range, now, firstListenAt);
  switch (range) {
    case "week":
    case "month": {
      const { from, to } = rangeOf({ kind: "days", days: range === "week" ? 7 : 30 }, now, 0);
      return { from, to, bucket };
    }
    case "year":
      return {
        from: new Date(now.getFullYear(), now.getMonth() - 11, 1).getTime(),
        to: open,
        bucket,
      };
    case "all":
      return { from: 0, to: open, bucket };
  }
}

/**
 * The buckets Rust added up for `chartRangeOf`, laid out for the chart, empty
 * ones included: a bar a day for a week or a month, a bar a month for the
 * year, and for all time a bar a month (at least twelve) or a year. A week is
 * labelled by weekday, a month by the date once a week, ending today, and a
 * January by its year. Rust counts in the time zone each song was heard in,
 * so a day number read back as UTC gives the local date.
 */
export function chartBars(
  range: ChartRange,
  buckets: readonly RecapBucket[],
  now: Date,
  firstListenAt: number | null,
): Bar[] {
  const heard = new Map(buckets.map((b) => [b.start, b.listenedMs]));
  const at = (day: number) => heard.get(day) ?? 0;
  // A January carries its year, so a run of months reads without the tooltip.
  // Past a year of months only Januaries and Julys get a label: the chart
  // drops labels that would overlap, and it must never drop the year. Februaries
  // stay blank for the same reason: in a narrow window "F" takes the year's room.
  const month = (year: number, index: number, sparse = false): Bar => {
    const date = new Date(Date.UTC(year, index, 1));
    const named = date.getUTCMonth();
    let label = "";
    if (named === 0) label = String(date.getUTCFullYear());
    else if (sparse) label = named === 6 ? ABBR_MONTH.format(date) : "";
    else if (named !== 1) label = SHORT_MONTH.format(date);
    return {
      label,
      title: LONG_MONTH.format(date),
      listenedMs: at(date.getTime() / DAY_MS),
    };
  };
  const thisYear = now.getFullYear();
  const thisMonth = now.getMonth();

  switch (range) {
    case "week":
    case "month": {
      const count = range === "week" ? 7 : 30;
      const last = Math.floor(Date.UTC(thisYear, thisMonth, now.getDate()) / DAY_MS);
      return Array.from({ length: count }, (_, i) => {
        const day = last - (count - 1) + i;
        const date = new Date(day * DAY_MS);
        const weekly = (count - 1 - i) % 7 === 0;
        return {
          label: count <= 7 ? SHORT_DAY.format(date) : weekly ? SHORT_DATE.format(date) : "",
          title: LONG_DAY.format(date),
          listenedMs: at(day),
        };
      });
    }
    case "year":
      return Array.from({ length: 12 }, (_, i) => month(thisYear, thisMonth - 11 + i));
    case "all": {
      if (chartBucket(range, now, firstListenAt) === "month") {
        const count = Math.max(monthsSince(firstListenAt, now), 12);
        return Array.from({ length: count }, (_, i) =>
          month(thisYear, thisMonth - count + 1 + i, count > 12),
        );
      }
      const years: Bar[] = [];
      for (let year = new Date(firstListenAt ?? now).getFullYear(); year <= thisYear; year++) {
        const label = String(year);
        years.push({ label, title: label, listenedMs: at(Date.UTC(year, 0, 1) / DAY_MS) });
      }
      return years;
    }
  }
}

/** `1,234 minutes`: Recap counts in minutes, as YouTube Music's does. */
export function formatMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return `${minutes.toLocaleString()} minute${minutes === 1 ? "" : "s"}`;
}

export function formatListens(listens: number): string {
  return `${listens.toLocaleString()} play${listens === 1 ? "" : "s"}`;
}

/** The hours of the day as bars, labelled every six hours. */
export function hourBars(hours: readonly number[]): Bar[] {
  return hours.map((listenedMs, hour) => ({
    label: hour % 6 === 0 ? `${hour}:00` : "",
    title: `${hour}:00 to ${hour + 1}:00`,
    listenedMs,
  }));
}

/** The y axis of a chart: where its gridlines go, and the value at the top. */
export interface Axis {
  /** Gridline values in milliseconds, from 0 up to `top`. */
  ticks: number[];
  top: number;
  /** A tick's label: minutes, or hours once the top passes ten hours. */
  format: (ms: number) => string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * An axis for values up to `most`, with about four round steps: 1, 2 or 5
 * times a power of ten, in minutes or in hours. The top is the first step at
 * or above `most`, so the tallest bar nearly fills the chart.
 */
export function axisFor(most: number): Axis {
  const hours = most > 10 * HOUR_MS;
  const unit = hours ? HOUR_MS : MINUTE_MS;
  const span = Math.max(most / unit, 1);
  const rough = span / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
  const steps = Math.max(1, Math.ceil(span / step - 1e-9));
  const ticks = Array.from({ length: steps + 1 }, (_, i) => i * step * unit);
  return {
    ticks,
    top: steps * step * unit,
    format: (ms) => `${Math.round((ms / unit) * 10) / 10}${hours ? " h" : " min"}`,
  };
}
