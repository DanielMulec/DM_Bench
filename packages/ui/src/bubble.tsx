import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

const bubbleVariants = cva("group/bubble relative flex w-fit max-w-[85%] min-w-0 flex-col gap-1", {
  variants: {
    variant: {
      muted: "*:data-[slot=bubble-content]:bg-muted",
      outline:
        "*:data-[slot=bubble-content]:border-dashed *:data-[slot=bubble-content]:border-border *:data-[slot=bubble-content]:bg-transparent *:data-[slot=bubble-content]:text-muted-foreground",
    },
  },
  defaultVariants: { variant: "muted" },
});

/**
 * shadcn/ui's Bubble parts for AI interfaces, in the Base UI style of variant A of the session
 * view's prototype: the rounded body of a message, filled, or drawn as an outline for one that
 * stands apart, such as one that was never taken.
 */
export const Bubble = ({
  className,
  variant,
  align = "start",
  ...props
}: ComponentProps<"div"> &
  VariantProps<typeof bubbleVariants> & { readonly align?: "start" | "end" }) => (
  <div
    data-slot="bubble"
    data-variant={variant ?? "muted"}
    className={cn(bubbleVariants({ variant }), align === "end" && "self-end", className)}
    {...props}
  />
);

export const BubbleContent = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="bubble-content"
    className={cn(
      "w-fit max-w-full min-w-0 overflow-hidden rounded-2xl border border-transparent px-4 py-2.5 text-[15px] leading-relaxed wrap-break-word whitespace-pre-wrap",
      className,
    )}
    {...props}
  />
);
