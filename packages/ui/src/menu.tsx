/**
 * shadcn/ui's Dropdown Menu on Base UI's Menu and Tailwind: a button that opens a list of
 * entries beside it.
 */
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

export const Menu = (props: ComponentProps<typeof MenuPrimitive.Root>) => (
  <MenuPrimitive.Root data-slot="menu" {...props} />
);

export const MenuTrigger = ({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuPrimitive.Trigger>, "className"> & {
  readonly className?: string;
}) => (
  <MenuPrimitive.Trigger
    data-slot="menu-trigger"
    className={cn(
      "inline-flex h-7 shrink-0 items-center justify-center rounded-md px-2 text-xs font-medium outline-none select-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-muted",
      className,
    )}
    {...props}
  />
);

/** The list of entries, in a layer of its own beside the trigger. */
export const MenuContent = ({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuPrimitive.Popup>, "className"> & {
  readonly className?: string;
}) => (
  <MenuPrimitive.Portal>
    <MenuPrimitive.Positioner className="z-50 outline-none" align="start" sideOffset={4}>
      <MenuPrimitive.Popup
        data-slot="menu-content"
        className={cn(
          "min-w-32 rounded-lg border border-border bg-background p-1 text-sm text-foreground shadow-md outline-none",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Positioner>
  </MenuPrimitive.Portal>
);

export const MenuItem = ({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuPrimitive.Item>, "className"> & {
  readonly className?: string;
}) => (
  <MenuPrimitive.Item
    data-slot="menu-item"
    className={cn(
      "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-[highlighted]:bg-muted",
      className,
    )}
    {...props}
  />
);
