/**
 * shadcn/ui's Trace parts for AI interfaces, on Base UI's Collapsible and Tailwind: the rows
 * of an agent's work, each a line that may open to show more.
 */
import { Collapsible } from "@base-ui/react/collapsible";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const Trace = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="trace"
    className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}
    {...props}
  />
);

export const TraceLine = ({
  className,
  status,
  ...props
}: ComponentProps<"span"> & { readonly status?: "running" | "error" | undefined }) => (
  <span
    data-slot="trace-line"
    data-status={status}
    className={cn(
      "flex w-fit max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground transition-colors data-[status=error]:text-destructive data-[status=running]:animate-pulse",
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
    className={cn("shrink-0 text-muted-foreground/70", className)}
    {...props}
  />
);

export const TraceCollapsible = ({
  className,
  ...props
}: ComponentProps<typeof Collapsible.Root>) => (
  <Collapsible.Root
    data-slot="trace-collapsible"
    className={cn("flex w-full min-w-0 flex-col", className)}
    {...props}
  />
);

// The mark that turns as the line opens.
const Chevron = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    className="size-3.5 shrink-0 transition-transform group-aria-expanded/trace-trigger:rotate-90"
  >
    <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

export const TraceCollapsibleTrigger = ({
  className,
  children,
  ...props
}: ComponentProps<typeof Collapsible.Trigger>) => (
  <Collapsible.Trigger
    data-slot="trace-collapsible-trigger"
    className={cn(
      "group/trace-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
      className,
    )}
    {...props}
  >
    {children}
    <Chevron />
  </Collapsible.Trigger>
);

export const TraceCollapsibleContent = ({
  className,
  children,
  ...props
}: ComponentProps<typeof Collapsible.Panel>) => (
  <Collapsible.Panel data-slot="trace-collapsible-content" className="min-w-0" {...props}>
    <div
      className={cn(
        "mt-1.5 mb-1 ml-1.5 flex min-w-0 flex-col gap-1.5 border-l border-border pl-4 text-sm wrap-break-word text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  </Collapsible.Panel>
);
