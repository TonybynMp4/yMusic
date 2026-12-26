import { describe, expect, it } from "vitest";

import { axisFor, chartBars, chartRangeOf, hourBars, periods, rangeOf } from "./recap.ts";

const DAY_MS = 86_400_000;
const SHORT_MONTH_JULY = new Intl.DateTimeFormat(undefined, {
  month: "short",
  timeZone: "UTC",
}).format(Date.UTC(2025, 6, 1));
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m, d) / DAY_MS;

describe("periods", () => {
  it("offers every year since the first listen, newest first", () => {
    const now = new Date(2026, 5, 1);
    const labels = periods(now, new Date(2024, 3, 2).getTime()).map((p) =>
      p.kind === "year" ? p.year : p.kind,
    );
    expect(labels).toEqual(["days", "days", 2026, 2025, 2024, "all"]);
  });

  it("offers this year with no history yet", () => {
    const years = periods(new Date(2026, 5, 1), null).filter((p) => p.kind === "year");
    expect(years).toEqual([{ kind: "year", year: 2026 }]);
  });
});

describe("rangeOf", () => {
  it("starts the last seven days at local midnight six days ago", () => {
    const now = new Date(2026, 5, 10, 15, 30);
    expect(rangeOf({ kind: "days", days: 7 }, now, 5).from).toBe(new Date(2026, 5, 4).getTime());
  });

  it("covers a calendar year", () => {
    const range = rangeOf({ kind: "year", year: 2025 }, new Date(2026, 0, 1), 5);
    expect(range.from).toBe(new Date(2025, 0, 1).getTime());
    expect(range.to).toBe(new Date(2026, 0, 1).getTime());
  });
});

describe("chartBars", () => {
  it("gives the year the last twelve months, ending this one, empty ones included", () => {
    const year = chartBars(
      "year",
      [
        { start: dayOf(2025, 6, 1), listenedMs: 1000 },
        { start: dayOf(2026, 0, 1), listenedMs: 2500 },
        { start: dayOf(2026, 5, 1), listenedMs: 300 },
      ],
      new Date(2026, 5, 15),
    );
    expect(year.map((b) => b.listenedMs)).toEqual([1000, 0, 0, 0, 0, 0, 2500, 0, 0, 0, 0, 300]);
    expect(year[6]!.label).toBe("2026");
    // Only February, which would crowd the year out of a narrow chart, is blank.
    expect(year.flatMap((b, i) => (b.label === "" ? [i] : []))).toEqual([7]);
  });

  it("gives the week a bar a day, ending today", () => {
    const week = chartBars(
      "week",
      [{ start: dayOf(2026, 5, 10), listenedMs: 60_000 }],
      new Date(2026, 5, 10, 12),
    );
    expect(week).toHaveLength(7);
    expect(week.at(-1)?.listenedMs).toBe(60_000);
    expect(week.slice(0, 6).every((b) => b.listenedMs === 0)).toBe(true);
  });

  it("labels the month's bars by date once a week, ending today", () => {
    const month = chartBars("month", [], new Date(2026, 5, 30, 12));
    const labelled = month.flatMap((b, i) => (b.label === "" ? [] : [i]));
    expect(labelled).toEqual([1, 8, 15, 22, 29]);
  });

  it("draws all time by month up to two years, and by year past that", () => {
    const now = new Date(2026, 5, 15);
    const since = (year: number, month: number) =>
      chartBars("all", [{ start: dayOf(year, month, 1), listenedMs: 5 }], now);
    expect(chartBars("all", [], now)).toHaveLength(12);
    const short = since(2025, 11);
    expect(short).toHaveLength(12);
    expect(short.at(-1)!.title).toContain("2026");
    const months = since(2024, 9);
    expect(months).toHaveLength(21);
    expect(months[0]!.listenedMs).toBe(5);
    // Past a year, only Januaries, which carry the year, and Julys are labelled.
    expect(months.map((b) => b.label).filter((l) => l !== "")).toEqual([
      "2025",
      SHORT_MONTH_JULY,
      "2026",
    ]);
    expect(since(2024, 6)).toHaveLength(24);
    expect(since(2024, 5).map((b) => b.label)).toEqual(["2024", "2025", "2026"]);
  });

  it("adds the months up when all time is drawn by year", () => {
    const years = chartBars(
      "all",
      [
        { start: dayOf(2022, 2, 1), listenedMs: 7 },
        { start: dayOf(2022, 11, 1), listenedMs: 3 },
        { start: dayOf(2024, 0, 1), listenedMs: 2 },
      ],
      new Date(2026, 5, 15),
    );
    expect(years.map((b) => b.label)).toEqual(["2022", "2023", "2024", "2025", "2026"]);
    expect(years.map((b) => b.listenedMs)).toEqual([10, 0, 2, 0, 0]);
  });
});

describe("chartRangeOf", () => {
  it("starts the year on the first of the month eleven months back", () => {
    const range = chartRangeOf("year", new Date(2026, 5, 15, 12));
    expect(range.from).toBe(new Date(2025, 6, 1).getTime());
    expect(range.bucket).toBe("month");
  });
});

describe("axisFor", () => {
  const MIN = 60_000;

  it("rounds the top up to a whole step in minutes", () => {
    const axis = axisFor(37 * MIN);
    expect(axis.ticks.map((t) => t / MIN)).toEqual([0, 10, 20, 30, 40]);
    expect(axis.top).toBe(40 * MIN);
    expect(axis.format(20 * MIN)).toBe("20 min");
  });

  it("switches to hours past ten hours", () => {
    const axis = axisFor(23 * 60 * MIN);
    expect(axis.ticks.map((t) => t / (60 * MIN))).toEqual([0, 10, 20, 30]);
    expect(axis.format(axis.top)).toBe("30 h");
  });

  it("keeps a value on a step as the top", () => {
    expect(axisFor(20 * MIN).top).toBe(20 * MIN);
  });

  it("still has a top with nothing heard", () => {
    const axis = axisFor(0);
    expect(axis.top).toBeGreaterThan(0);
    expect(axis.ticks[0]).toBe(0);
  });
});

describe("hourBars", () => {
  it("labels every sixth hour", () => {
    const hours = hourBars(Array.from({ length: 24 }, () => 0));
    expect(hours.filter((h) => h.label !== "").map((h) => h.label)).toEqual([
      "0:00",
      "6:00",
      "12:00",
      "18:00",
    ]);
    expect(hours[8]!.title).toBe("8:00 to 9:00");
  });
});
