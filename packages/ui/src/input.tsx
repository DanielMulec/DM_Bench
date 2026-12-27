/**
 * shadcn/ui's Input, in the Base UI style of variant A of the session view's prototype: a
 * field of one line with the ring of the interface while it has the focus.
 */
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const Input = ({ className, ...props }: ComponentProps<"input">) => (
  <input
    data-slot="input"
    className={cn(
      "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm transition-[color,box-shadow,border-color] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 dark:bg-input/30",
      className,
    )}
    {...props}
  />
);
