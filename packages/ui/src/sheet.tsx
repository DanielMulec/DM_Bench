import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ReactNode } from "react";

import { cn } from "./class-names.ts";

/**
 * A sheet that slides in from the right over the page, as Variant A draws one, the width of the
 * page; a click on the dimmed page beside it or Escape closes it, as does what it holds. It
 * draws no control of its own to close it.
 */
export const Sheet = ({
  open,
  onClose,
  title,
  description,
  className,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Its name, which only a screen reader reads. */
  readonly title: string;
  /** What it holds, in a sentence, which only a screen reader reads. */
  readonly description: string;
  readonly className?: string;
  readonly children: ReactNode;
}) => (
  <DialogPrimitive.Root
    open={open}
    onOpenChange={(opened) => {
      if (!opened) {
        onClose();
      }
    }}
  >
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="sheet-overlay"
        className="fixed inset-0 z-50 bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
      />
      <DialogPrimitive.Popup
        data-slot="sheet-content"
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col border-l bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg outline-none transition duration-200 ease-in-out data-ending-style:translate-x-[2.5rem] data-ending-style:opacity-0 data-starting-style:translate-x-[2.5rem] data-starting-style:opacity-0",
          className,
        )}
      >
        <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
        <DialogPrimitive.Description className="sr-only">{description}</DialogPrimitive.Description>
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
);
