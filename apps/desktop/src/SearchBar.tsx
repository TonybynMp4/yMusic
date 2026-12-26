import type { RefObject } from "react";
import { IconHistory, IconSearch, IconX } from "@tabler/icons-react";

import { IconButton } from "@/components/IconButton";
import { Input } from "@/components/ui/input";
import type { RecentSearch } from "./useSearchHistory.ts";

/**
 * The search box above every page, with the recent searches that drop down
 * from it. Focus is tracked on the box and its list together, so Tab can
 * move into the recent searches without closing them.
 */
export function SearchBar(props: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  /** The user typed. Clearing with the button calls `onClear` instead. */
  onQuery: (query: string) => void;
  onClear: () => void;
  /** Enter was pressed. */
  onSubmit: () => void;
  onFocusedChange: (focused: boolean) => void;
  /** The searches to drop down from the box. None when empty. */
  recent: RecentSearch[];
  /** A recent search was picked. */
  onSearch: (query: string) => void;
}) {
  const focusBox = () => props.inputRef.current?.focus();
  return (
    <div
      className="relative min-w-0 flex-1"
      onFocus={() => props.onFocusedChange(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) props.onFocusedChange(false);
      }}
    >
      <IconSearch
        size={15}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        ref={props.inputRef}
        type="search"
        value={props.query}
        onChange={(e) => props.onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") props.onSubmit();
          if (e.key === "Escape") e.currentTarget.blur();
        }}
        placeholder="Search YouTube Music and your files"
        // A pill on a dark field, which is the shape YouTube Music uses.
        className="h-9 rounded-full bg-secondary pr-9 pl-9"
      />
      {props.query.length > 0 && (
        <IconButton
          label="Clear search"
          size="icon-xs"
          onClick={() => {
            props.onClear();
            focusBox();
          }}
          className="absolute top-1/2 right-2 -translate-y-1/2"
        >
          <IconX />
        </IconButton>
      )}
      {props.recent.length > 0 && (
        <RecentSearches
          floating
          recent={props.recent}
          onSearch={props.onSearch}
          onRemoved={focusBox}
        />
      )}
    </div>
  );
}

/**
 * Past searches, as YouTube Music lists them: on the empty search page, or
 * `floating` under the empty search box over any other page. A mouse down on
 * the floating list would blur the box and close the list before the click
 * lands, so it is held back. A removed entry takes its focused button with
 * it, so `onRemoved` puts focus back on the box.
 */
export function RecentSearches(props: {
  recent: RecentSearch[];
  onSearch: (query: string) => void;
  onRemoved: () => void;
  floating?: boolean;
}) {
  return (
    <ul
      aria-label="Recent searches"
      onMouseDown={props.floating ? (e) => e.preventDefault() : undefined}
      className={
        props.floating
          ? "absolute top-full right-0 left-0 z-40 mt-1 max-h-96 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10"
          : "px-1"
      }
    >
      {props.recent.map((entry) => (
        <li key={entry.query} className="flex items-center rounded-md hover:bg-accent">
          <button
            type="button"
            onClick={() => props.onSearch(entry.query)}
            className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-sm"
          >
            <IconHistory size={16} className="shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{entry.query}</span>
          </button>
          {entry.remove && (
            <IconButton
              label={`Remove ${entry.query}`}
              size="icon-xs"
              onClick={() => {
                entry.remove?.();
                props.onRemoved();
              }}
            >
              <IconX />
            </IconButton>
          )}
        </li>
      ))}
    </ul>
  );
}
