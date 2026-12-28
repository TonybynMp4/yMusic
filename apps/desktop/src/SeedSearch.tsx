import { useEffect, useState } from "react";
import { IconCheck, IconSearch } from "@tabler/icons-react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { maxRadioSeeds } from "@ymusic/core";

import { Art } from "@/components/Art";
import { CarouselArrows, useCarousel } from "@/components/Carousel";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { engine } from "./engine.ts";
import { seedKey, seedsFrom, type RadioSeed } from "./radioSeeds.ts";

/** The builder's search box, with what it found, or `suggestions` until you type. */
export function SeedSearch({
  full,
  picked,
  suggestions,
  onToggle,
}: {
  full: boolean;
  /** Keys of the seeds picked, shown ticked. */
  picked: Set<string>;
  suggestions: RadioSeed[];
  onToggle: (seed: RadioSeed) => void;
}) {
  const [query, setQuery] = useState("");
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query.trim()), 350);
    return () => clearTimeout(timer);
  }, [query]);
  // Signed out, as the search box does while typing, so it stays out of the
  // account's search history.
  const search = useQuery({
    queryKey: ["radio-seed-search", settled],
    queryFn:
      settled === ""
        ? skipToken
        : async () => seedsFrom((await engine.search(settled, { signedOut: true })).results),
    staleTime: 5 * 60_000,
  });
  const searching = query.trim() !== "";
  const results = searching ? (search.data ?? []) : suggestions;

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <IconSearch
          size={16}
          className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          autoFocus
          aria-label="Search for artists and songs"
          placeholder="Search for artists and songs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          // The search runs as you type; Enter would submit the form and start the mix.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          className="pl-8"
        />
        {search.isFetching && (
          <Spinner
            size={14}
            label="Searching"
            className="absolute top-1/2 right-2.5 -translate-y-1/2"
          />
        )}
      </div>
      {full && (
        <p className="text-xs text-muted-foreground">
          Up to {maxRadioSeeds} artists and songs. Remove one to add another.
        </p>
      )}
      {results.length > 0 && (
        <SeedGallery
          label={searching ? "Search results" : "From your library"}
          seeds={results}
          picked={picked}
          full={full}
          onToggle={onToggle}
        />
      )}
      {searching && search.isSuccess && settled === query.trim() && results.length === 0 && (
        <p className="text-xs text-muted-foreground">No artists or songs found.</p>
      )}
    </div>
  );
}

/** A row of artists and songs to pick from, scrolling sideways like a shelf. */
function SeedGallery({
  label,
  seeds,
  picked,
  full,
  onToggle,
}: {
  label: string;
  seeds: RadioSeed[];
  picked: Set<string>;
  full: boolean;
  onToggle: (seed: RadioSeed) => void;
}) {
  const row = useCarousel();
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
        <CarouselArrows carousel={row} />
      </div>
      <ul ref={row.ref} className="no-scrollbar -mx-6 flex gap-3 overflow-x-auto px-6">
        {seeds.map((seed) => {
          const name = seed.kind === "artist" ? seed.name : seed.title;
          const on = picked.has(seedKey(seed));
          const round = seed.kind === "artist";
          return (
            <li key={seedKey(seed)} className="w-24 shrink-0">
              <button
                type="button"
                aria-pressed={on}
                disabled={full && !on}
                onClick={() => onToggle(seed)}
                className="group flex w-full flex-col gap-1.5 text-left outline-none disabled:opacity-50"
              >
                <span className="relative">
                  <Art
                    thumbnails={seed.thumbnails}
                    width={96}
                    className={cn(
                      "size-24 transition-opacity group-hover:opacity-80 group-focus-visible:ring-2 group-focus-visible:ring-ring",
                      round ? "rounded-full" : "rounded-md",
                    )}
                  />
                  {on && (
                    <span
                      className={cn(
                        "absolute inset-0 flex items-center justify-center bg-black/50 text-white",
                        round ? "rounded-full" : "rounded-md",
                      )}
                    >
                      <IconCheck size={28} />
                    </span>
                  )}
                </span>
                <span className={cn("min-w-0", round && "text-center")}>
                  <span className="line-clamp-2 text-xs">{name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {round ? "Artist" : "Song"}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
