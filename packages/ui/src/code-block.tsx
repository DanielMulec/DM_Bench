/**
 * shadcn/ui's Code Block parts for AI interfaces, on Tailwind: a framed block of code, one
 * element for each line. The colours of the code come from whoever fills it.
 */
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const CodeBlock = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="code-block"
    className={cn(
      "flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border text-xs",
      className,
    )}
    {...props}
  />
);

export const CodeBlockContent = ({ className, ...props }: ComponentProps<"pre">) => (
  <pre
    data-slot="code-block-content"
    className={cn("overflow-x-auto p-3 font-mono leading-5", className)}
    {...props}
  />
);

export const CodeBlockLine = ({ className, ...props }: ComponentProps<"span">) => (
  <span data-slot="code-block-line" className={cn("block min-h-5", className)} {...props} />
);
