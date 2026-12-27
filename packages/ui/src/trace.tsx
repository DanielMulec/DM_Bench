import { Collapsible } from "@base-ui/react/collapsible";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";
import { ChevronRightIcon } from "./icons.ts";

export const Trace = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="trace"
    className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}
    {...props}
  />
);

/** One line: an icon, a title and a word on how it stands; muted, red when it went wrong. */
export const TraceLine = ({
  className,
  status,
  ...props
}: ComponentProps<"span"> & {
  readonly status?: "running" | "error" | undefined;
}) => (
  <span
    data-slot="trace-line"
    data-status={status}
    className={cn(
      "flex min-h-7 w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground transition-colors in-[button:hover]:text-foreground data-[status=error]:text-destructive data-[status=running]:*:data-[slot=trace-title]:shimmer",
      className,
    )}
    {...props}
  />
);

export const TraceIcon = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    data-slot="trace-icon"
    aria-hidden="true"
    className={cn(
      "flex size-4 shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
      className,
    )}
    {...props}
  />
);

export const TraceTitle = ({ className, ...props }: ComponentProps<"span">) => (
  <span data-slot="trace-title" className={cn("min-w-0 truncate", className)} {...props} />
);

export const TraceDescription = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    data-slot="trace-description"
    className={cn("flex shrink-0 items-center gap-1 text-xs tabular-nums", className)}
    {...props}
  />
);

export const TraceCollapsible = ({
  className,
  ...props
}: Styled<ComponentProps<typeof Collapsible.Root>>) => (
  <Collapsible.Root
    data-slot="trace-collapsible"
    className={cn("flex w-full min-w-0 flex-col", className)}
    {...props}
  />
);

/**
 * The line that opens and closes, with a chevron at its end that turns as it opens: in the
 * line's colour, or smaller and fainter with `quietChevron`, as on the line a Turn's work folds
 * behind.
 */
export const TraceCollapsibleTrigger = ({
  className,
  children,
  quietChevron = false,
  ...props
}: Styled<ComponentProps<typeof Collapsible.Trigger>> & { readonly quietChevron?: boolean }) => (
  <Collapsible.Trigger
    data-slot="trace-collapsible-trigger"
    className={cn(
      "group/trace-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 has-[[data-status=error]]:text-destructive",
      className,
    )}
    {...props}
  >
    {children}
    <TraceIcon
      className={cn(
        "transition-transform group-aria-expanded/trace-trigger:rotate-90",
        quietChevron && "opacity-60",
      )}
    >
      <ChevronRightIcon className={quietChevron ? "size-3.5" : undefined} />
    </TraceIcon>
  </Collapsible.Trigger>
);

export const TraceCollapsibleContent = ({
  className,
  children,
  ...props
}: Styled<ComponentProps<typeof Collapsible.Panel>>) => (
  <Collapsible.Panel
    data-slot="trace-collapsible-content"
    className="h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height] duration-200 data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none"
    {...props}
  >
    <div
      className={cn(
        "mt-2 mb-1 ml-[calc(--spacing(2)-1px)] flex min-w-0 flex-col gap-1.5 border-l pr-1 pl-4 text-sm leading-relaxed wrap-break-word text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  </Collapsible.Panel>
);
