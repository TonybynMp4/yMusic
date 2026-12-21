import { type ReactNode, useId, useState } from "react";
import { IconChartArea, IconChartBar } from "@tabler/icons-react";

import { cn } from "@/lib/utils";
import { axisFor, type Bar, formatMinutes } from "./recap.ts";

type Series = "time" | "hours";
type Style = "bars" | "area";

/**
 * The listening chart in a card of its own: over the period, or by hour of
 * the day, as bars or an area, with a y axis in minutes or hours and the exact
 * figure on hover. `animationKey` replays the rise when it changes, which the
 * page sets to the period shown.
 */
export function RecapChart(props: {
  overTime: readonly Bar[];
  hours: readonly Bar[];
  animationKey: string;
  className?: string | undefined;
  /** Height of the plot, as a Tailwind class. */
  height?: string;
}) {
  const [series, setSeries] = useState<Series>("time");
  const [style, setStyle] = useState<Style>("bars");
  const shown = series === "time" ? props.overTime : props.hours;

  return (
    <div className={cn("flex flex-col gap-4 rounded-xl bg-secondary p-4", props.className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="What the chart shows"
          value={series}
          onChange={setSeries}
          options={[
            { value: "time", label: "Over time" },
            { value: "hours", label: "Time of day" },
          ]}
        />
        <Segmented
          label="Chart style"
          value={style}
          onChange={setStyle}
          options={[
            { value: "bars", label: <IconChartBar size={16} />, title: "Bars" },
            { value: "area", label: <IconChartArea size={16} />, title: "Area" },
          ]}
        />
      </div>
      <Plot
        key={`${props.animationKey}:${series}:${style}`}
        bars={shown}
        style={style}
        height={props.height ?? "h-44"}
      />
    </div>
  );
}

function Plot(props: { bars: readonly Bar[]; style: Style; height: string }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const axis = axisFor(Math.max(0, ...props.bars.map((b) => b.listenedMs)));
  const count = props.bars.length;
  const share = (ms: number) => (ms / axis.top) * 100;
  const hover = hovered === null ? null : props.bars[hovered];

  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-2">
      <div className={cn("relative w-12", props.height)} aria-hidden>
        {axis.ticks.map((tick) => (
          <span
            key={tick}
            className="absolute right-0 translate-y-1/2 text-[10px] text-muted-foreground tabular-nums"
            style={{ bottom: `${share(tick)}%` }}
          >
            {axis.format(tick)}
          </span>
        ))}
      </div>

      <div className={cn("relative", props.height)} onMouseLeave={() => setHovered(null)}>
        {axis.ticks.map((tick) => (
          <div
            key={tick}
            aria-hidden
            className={cn(
              "absolute inset-x-0 border-t",
              tick === 0 ? "border-foreground/25" : "border-dashed border-foreground/10",
            )}
            style={{ bottom: `${share(tick)}%` }}
          />
        ))}

        {props.style === "area" && <Area bars={props.bars} share={share} hovered={hovered} />}

        <div className="absolute inset-0 flex items-end gap-[2px]" role="list">
          {props.bars.map((bar, index) => (
            <div
              key={index}
              role="listitem"
              aria-label={`${bar.title}: ${formatMinutes(bar.listenedMs)}`}
              onMouseEnter={() => setHovered(index)}
              className="flex h-full min-w-0 flex-1 items-end"
            >
              {props.style === "bars" && bar.listenedMs > 0 && (
                <div
                  className={cn(
                    "recap-rise w-full rounded-t-[3px] transition-colors",
                    hovered === index ? "bg-foreground" : "bg-foreground/70",
                  )}
                  style={{
                    height: `${share(bar.listenedMs)}%`,
                    animationDelay: `${Math.min(index, 40) * 12}ms`,
                  }}
                />
              )}
            </div>
          ))}
        </div>

        {hover && hovered !== null && (
          <div
            role="tooltip"
            className={cn(
              "pointer-events-none absolute z-10 mb-2 rounded-md border border-border bg-accent px-2 py-1 text-xs whitespace-nowrap shadow-lg",
              hovered < count * 0.2
                ? "translate-x-0"
                : hovered >= count * 0.8
                  ? "-translate-x-full"
                  : "-translate-x-1/2",
            )}
            style={{
              left: `${((hovered + 0.5) / count) * 100}%`,
              bottom: `${Math.min(share(hover.listenedMs), 85)}%`,
            }}
          >
            <span className="block text-muted-foreground">{hover.title}</span>
            <span className="block font-medium tabular-nums">
              {formatMinutes(hover.listenedMs)}
            </span>
          </div>
        )}
      </div>

      <div />
      <div className="mt-1 flex gap-[2px]" aria-hidden>
        {props.bars.map((bar, index) => (
          <span
            key={index}
            className="min-w-0 flex-1 overflow-visible text-center text-[10px] whitespace-nowrap text-muted-foreground"
          >
            {bar.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The area style: a filled line through the middle of each bar's slot. */
function Area(props: {
  bars: readonly Bar[];
  share: (ms: number) => number;
  hovered: number | null;
}) {
  const count = props.bars.length;
  const points = props.bars.map((bar, i) => [i + 0.5, 100 - props.share(bar.listenedMs)] as const);
  const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const fill = `${line} L${count - 0.5},100 L0.5,100 Z`;
  const hovered = props.hovered === null ? null : points[props.hovered];
  const gradient = useId();
  return (
    <>
      <svg
        aria-hidden
        className="recap-rise absolute inset-0 size-full overflow-visible"
        viewBox={`0 0 ${count} 100`}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.35" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={fill} fill={`url(#${gradient})`} />
        <path
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {hovered && (
        <span
          aria-hidden
          className="absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-background bg-foreground"
          style={{ left: `${(hovered[0] / count) * 100}%`, bottom: `${100 - hovered[1]}%` }}
        />
      )}
    </>
  );
}

function Segmented<T extends string>(props: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: ReactNode; title?: string }[];
}) {
  return (
    <div role="group" aria-label={props.label} className="flex rounded-lg bg-background p-0.5">
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === props.value}
          aria-label={option.title}
          title={option.title}
          onClick={() => props.onChange(option.value)}
          className={cn(
            "flex h-7 items-center rounded-md px-2.5 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            option.value === props.value
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
