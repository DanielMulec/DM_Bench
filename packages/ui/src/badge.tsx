/**
 * shadcn/ui's Badge, in the Base UI style of variant A of the session view's prototype: a
 * small label in a pill, muted, or warm for something that waits for the user.
 */
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        secondary: "bg-secondary text-secondary-foreground ring-1 ring-foreground/5",
        attention: "bg-waiting/15 text-waiting-foreground",
      },
    },
    defaultVariants: { variant: "secondary" },
  },
);

export const Badge = ({
  className,
  variant,
  ...props
}: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) => (
  <span
    data-slot="badge"
    data-variant={variant ?? "secondary"}
    className={cn(badgeVariants({ variant }), className)}
    {...props}
  />
);
