import { describe, expect, it } from "vitest";

import { axisFor, bars, hourBars, peak, periods, rangeOf } from "./recap.ts";

const DAY_MS = 86_400_000;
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

describe("bars", () => {
  it("gives a year twelve months, empty ones included", () => {
    const year = bars(
      { kind: "year", year: 2026 },
      [
        { day: dayOf(2026, 0, 31), listenedMs: 1000 },
        { day: dayOf(2026, 2, 1), listenedMs: 2000 },
        { day: dayOf(2026, 2, 31), listenedMs: 500 },
      ],
      new Date(2026, 5, 1),
    );
    expect(year.map((b) => b.listenedMs)).toEqual([1000, 0, 2500, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("gives the last week a bar a day, ending today", () => {
    const now = new Date(2026, 5, 10, 12);
    const week = bars(
      { kind: "days", days: 7 },
      [{ day: dayOf(2026, 5, 10), listenedMs: 60_000 }],
      now,
    );
    expect(week).toHaveLength(7);
    expect(week.at(-1)?.listenedMs).toBe(60_000);
    expect(week.slice(0, 6).every((b) => b.listenedMs === 0)).toBe(true);
  });

  it("labels a month's bars by date once a week, ending today", () => {
    const month = bars({ kind: "days", days: 30 }, [], new Date(2026, 5, 30, 12));
    const labelled = month.flatMap((b, i) => (b.label === "" ? [] : [i]));
    expect(labelled).toEqual([1, 8, 15, 22, 29]);
    expect(month[29]!.label).not.toBe(month[22]!.label);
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

describe("peak", () => {
  it("picks the most heard bar, the first on a tie, and none when all are empty", () => {
    const bar = (label: string, listenedMs: number) => ({ label, title: label, listenedMs });
    expect(peak([bar("a", 1), bar("b", 5), bar("c", 5)])?.label).toBe("b");
    expect(peak([bar("a", 0)])).toBeNull();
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
