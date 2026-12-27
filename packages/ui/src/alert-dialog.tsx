/**
 * shadcn/ui's Alert Dialog on Base UI's Alert Dialog, in the Base UI style of variant A of the
 * session view's prototype: a question in a layer of its own over the page, which waits for
 * the user's answer, with its answers in a row at its foot.
 */
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";

export const AlertDialog = (props: ComponentProps<typeof AlertDialogPrimitive.Root>) => (
  <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
);

/** The question's layer, over a backdrop that dims the page. */
export const AlertDialogContent = ({
  className,
  ...props
}: Styled<ComponentProps<typeof AlertDialogPrimitive.Popup>>) => (
  <AlertDialogPrimitive.Portal>
    <AlertDialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/30 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/50" />
    <AlertDialogPrimitive.Popup
      data-slot="alert-dialog-content"
      className={cn(
        "fixed top-1/2 left-1/2 z-50 flex w-[28rem] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-5 rounded-xl bg-popover p-5 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10 outline-none transition-[opacity,scale] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  </AlertDialogPrimitive.Portal>
);

export const AlertDialogTitle = ({
  className,
  ...props
}: Styled<ComponentProps<typeof AlertDialogPrimitive.Title>>) => (
  <AlertDialogPrimitive.Title
    data-slot="alert-dialog-title"
    className={cn("text-base leading-snug font-semibold text-balance", className)}
    {...props}
  />
);

export const AlertDialogDescription = ({
  className,
  ...props
}: Styled<ComponentProps<typeof AlertDialogPrimitive.Description>>) => (
  <AlertDialogPrimitive.Description
    data-slot="alert-dialog-description"
    className={cn("leading-relaxed text-pretty text-muted-foreground", className)}
    {...props}
  />
);

/** The answers, at the dialog's foot, the one it asks for last. */
export const AlertDialogFooter = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="alert-dialog-footer"
    className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
    {...props}
  />
);
