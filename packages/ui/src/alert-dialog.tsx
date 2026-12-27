/**
 * shadcn/ui's Alert Dialog on Base UI's Alert Dialog and Tailwind: a question in a layer of
 * its own over the page, which waits for the user's answer.
 */
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const AlertDialog = (props: ComponentProps<typeof AlertDialogPrimitive.Root>) => (
  <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
);

/** The question's layer, over a backdrop that dims the page. */
export const AlertDialogContent = ({
  className,
  ...props
}: Omit<ComponentProps<typeof AlertDialogPrimitive.Popup>, "className"> & {
  readonly className?: string;
}) => (
  <AlertDialogPrimitive.Portal>
    <AlertDialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/30" />
    <AlertDialogPrimitive.Popup
      data-slot="alert-dialog-content"
      className={cn(
        "fixed top-1/2 left-1/2 z-50 flex w-96 max-w-[calc(100%-3rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-lg border border-border bg-background p-4 text-sm text-foreground shadow-lg outline-none",
        className,
      )}
      {...props}
    />
  </AlertDialogPrimitive.Portal>
);

export const AlertDialogTitle = ({
  className,
  ...props
}: Omit<ComponentProps<typeof AlertDialogPrimitive.Title>, "className"> & {
  readonly className?: string;
}) => (
  <AlertDialogPrimitive.Title
    data-slot="alert-dialog-title"
    className={cn("text-base font-semibold", className)}
    {...props}
  />
);

export const AlertDialogDescription = ({
  className,
  ...props
}: Omit<ComponentProps<typeof AlertDialogPrimitive.Description>, "className"> & {
  readonly className?: string;
}) => (
  <AlertDialogPrimitive.Description
    data-slot="alert-dialog-description"
    className={cn("text-muted-foreground", className)}
    {...props}
  />
);
