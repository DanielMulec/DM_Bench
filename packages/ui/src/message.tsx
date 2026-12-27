import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

/**
 * shadcn/ui's Message parts for AI interfaces, on Tailwind.
 */
export const Message = ({
  className,
  align = "start",
  ...props
}: ComponentProps<"div"> & { readonly align?: "start" | "end" }) => (
  <div
    data-slot="message"
    data-align={align}
    className={cn(
      "group/message relative flex w-full min-w-0 gap-2 text-sm data-[align=end]:flex-row-reverse",
      className,
    )}
    {...props}
  />
);

export const MessageContent = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="message-content"
    className={cn(
      "flex w-full min-w-0 flex-col gap-2.5 wrap-break-word group-data-[align=end]/message:*:data-slot:self-end",
      className,
    )}
    {...props}
  />
);
