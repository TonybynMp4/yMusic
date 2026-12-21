import type { RecapDay, RecapRange } from "@ymusic/ipc";

const DAY_MS = 86_400_000;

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
const LONG_MONTH = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * The days Rust returned, laid out for a chart: one bar a day for the last
 * few days, one a month for a year, and one a year for all time. Days and
 * months with nothing heard still get a bar. A week's bars are labelled by
 * weekday, and longer stretches by the date once a week, ending today. Rust
 * counts days in the time zone each song was heard in, so a day number read
 * back as UTC gives the local date.
 */
export function bars(period: Period, days: readonly RecapDay[], now: Date): Bar[] {
  const heard = (from: number, to: number) =>
    days.reduce((sum, d) => (d.day >= from && d.day < to ? sum + d.listenedMs : sum), 0);
  const dayOf = (date: Date) =>
    Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);

  switch (period.kind) {
    case "days": {
      const last = dayOf(now);
      return Array.from({ length: period.days }, (_, i) => {
        const day = last - (period.days - 1) + i;
        const date = new Date(day * DAY_MS);
        const weekly = (period.days - 1 - i) % 7 === 0;
        return {
          label: period.days <= 7 ? SHORT_DAY.format(date) : weekly ? SHORT_DATE.format(date) : "",
          title: LONG_DAY.format(date),
          listenedMs: heard(day, day + 1),
        };
      });
    }
    case "year":
      return Array.from({ length: 12 }, (_, month) => {
        const from = Date.UTC(period.year, month, 1) / DAY_MS;
        const to = Date.UTC(period.year, month + 1, 1) / DAY_MS;
        const date = new Date(from * DAY_MS);
        return {
          label: SHORT_MONTH.format(date),
          title: LONG_MONTH.format(date),
          listenedMs: heard(from, to),
        };
      });
    case "all": {
      const first = days[0];
      const firstYear =
        first === undefined ? now.getFullYear() : new Date(first.day * DAY_MS).getUTCFullYear();
      const years: Bar[] = [];
      for (let year = firstYear; year <= now.getFullYear(); year++) {
        const from = Date.UTC(year, 0, 1) / DAY_MS;
        const to = Date.UTC(year + 1, 0, 1) / DAY_MS;
        years.push({ label: String(year), title: String(year), listenedMs: heard(from, to) });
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
 * An axis for values up to `most`, with about `count` round steps: 1, 2 or 5
 * times a power of ten, in minutes or in hours. The top is the first step at
 * or above `most`, so the tallest bar nearly fills the chart.
 */
export function axisFor(most: number, count = 4): Axis {
  const hours = most > 10 * HOUR_MS;
  const unit = hours ? HOUR_MS : MINUTE_MS;
  const span = Math.max(most / unit, 1);
  const rough = span / count;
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

/** The bar heard the most, or null when nothing was. Ties go to the first. */
export function peak(series: readonly Bar[]): Bar | null {
  let best: Bar | null = null;
  for (const bar of series) if (bar.listenedMs > (best?.listenedMs ?? 0)) best = bar;
  return best;
}
