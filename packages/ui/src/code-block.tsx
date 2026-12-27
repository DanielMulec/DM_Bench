/**
 * shadcn/ui's Code Block parts for AI interfaces, in the Base UI style of variant A of the
 * session view's prototype: a framed block of code, one element for each line, with a copy
 * button in its corner that shows on hover and focus, or always. The colours of the code come
 * from whoever fills it; the button's words too, since this library holds no text.
 */
import { useEffect, useState } from "react";
import type { ComponentProps } from "react";

import { Button } from "./button.tsx";
import { cn } from "./class-names.ts";
import { copyText } from "./copy-text.ts";
import { CheckIcon, CopyIcon } from "./icons.ts";

export const CodeBlock = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="code-block"
    className={cn(
      "group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input text-xs text-foreground dark:bg-input/30",
      className,
    )}
    {...props}
  />
);

export const CodeBlockContent = ({ className, ...props }: ComponentProps<"pre">) => (
  <pre
    data-slot="code-block-content"
    className={cn(
      "overflow-x-auto px-3 py-2.5 font-mono leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
      className,
    )}
    {...props}
  />
);

export const CodeBlockLine = ({ className, ...props }: ComponentProps<"span">) => (
  <span data-slot="code-block-line" className={cn("block min-h-5", className)} {...props} />
);

/** The corner of the block for its buttons: shown on hover and focus, or always when `shown`. */
export const CodeBlockActions = ({
  className,
  shown = false,
  ...props
}: ComponentProps<"div"> & { readonly shown?: boolean }) => (
  <div
    data-slot="code-block-actions"
    data-shown={shown || undefined}
    className={cn(
      "absolute top-1.5 right-1.5 z-10 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/code-block:opacity-100 group-hover/code-block:opacity-100 data-shown:opacity-100 pointer-coarse:opacity-100 *:[button]:bg-background *:[button]:ring-1 *:[button]:ring-foreground/10",
      className,
    )}
    {...props}
  />
);

// How long the button shows that it copied.
const copiedFor = 2000;

/** Copies the text, and shows a check mark for a moment once it has. */
export const CodeBlockCopyButton = ({
  value,
  label,
  copiedLabel,
}: {
  readonly value: string;
  /** What the button does, for a screen reader and on hover. */
  readonly label: string;
  /** That it has copied, said while the check mark shows. */
  readonly copiedLabel: string;
}) => {
  const [copied, setCopied] = useState(false);
  // oxlint-disable-next-line dm-bench/no-use-effect -- a timer that takes the check mark away
  useEffect(() => {
    if (!copied) {
      return undefined;
    }
    const timeout = setTimeout(() => setCopied(false), copiedFor);
    return () => clearTimeout(timeout);
  }, [copied]);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        data-slot="code-block-copy-button"
        aria-label={copied ? copiedLabel : label}
        title={copied ? copiedLabel : label}
        onClick={(event) => void copyText(value, event.currentTarget).then(setCopied)}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? copiedLabel : null}
      </span>
    </>
  );
};
