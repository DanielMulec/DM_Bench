/**
 * The ring of variant A of the session view's prototype that turns while something works,
 * in the colour of working.
 */
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const Spinner = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    data-slot="spinner"
    aria-hidden="true"
    className={cn(
      "inline-block size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-working/25 border-t-working motion-reduce:animate-[spin_2.4s_linear_infinite]",
      className,
    )}
    {...props}
  />
);
