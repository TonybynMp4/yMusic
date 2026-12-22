import { IconLibrary, IconThumbUpFilled } from "@tabler/icons-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SongLibraryStatus } from "./searchLibrary.ts";

/**
 * Shown on a search song row while signed in, telling a liked song or one in
 * your library apart from one that is neither. Reserves a fixed slot so icons,
 * action menus and durations stay aligned down the list.
 */
export function SongLibraryBadge({ status }: { status: SongLibraryStatus }) {
  if (status === "none") return <span aria-hidden className="inline-flex w-5 shrink-0" />;
  const liked = status === "liked";
  const label = liked ? "In Liked Music" : "In your library";
  return (
    <span className="inline-flex w-5 shrink-0 items-center justify-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              tabIndex={0}
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
              className={
                liked
                  ? "inline-flex text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  : "inline-flex text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
              }
            />
          }
        >
          {liked ? <IconThumbUpFilled size={15} /> : <IconLibrary size={15} stroke={1.75} />}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </span>
  );
}
