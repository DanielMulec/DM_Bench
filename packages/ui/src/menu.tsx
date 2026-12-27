/**
 * shadcn/ui's Dropdown Menu on Base UI's Menu, in the Base UI style of variant A of the
 * session view's prototype: a trigger that opens a list of entries beside it, plain entries,
 * a destructive one, and a group of entries of which one is picked, under a label.
 */
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";
import { CheckIcon } from "./icons.ts";

export const Menu = (props: ComponentProps<typeof MenuPrimitive.Root>) => (
  <MenuPrimitive.Root data-slot="menu" {...props} />
);

/** The trigger, drawn by whoever places it, usually through `render` as a Button. */
export const MenuTrigger = (props: ComponentProps<typeof MenuPrimitive.Trigger>) => (
  <MenuPrimitive.Trigger data-slot="menu-trigger" {...props} />
);

/** The list of entries, in a layer of its own beside the trigger. */
export const MenuContent = ({
  className,
  align = "start",
  side = "bottom",
  sideOffset = 4,
  ...props
}: Styled<ComponentProps<typeof MenuPrimitive.Popup>> &
  Pick<ComponentProps<typeof MenuPrimitive.Positioner>, "align" | "side" | "sideOffset">) => (
  <MenuPrimitive.Portal>
    <MenuPrimitive.Positioner
      className="isolate z-50 outline-none"
      align={align}
      side={side}
      sideOffset={sideOffset}
    >
      <MenuPrimitive.Popup
        data-slot="menu-content"
        className={cn(
          "z-50 max-h-(--available-height) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Positioner>
  </MenuPrimitive.Portal>
);

const itemClass =
  "relative flex cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export const MenuItem = ({
  className,
  variant = "default",
  ...props
}: Styled<ComponentProps<typeof MenuPrimitive.Item>> & {
  readonly variant?: "default" | "destructive";
}) => (
  <MenuPrimitive.Item
    data-slot="menu-item"
    data-variant={variant}
    className={cn(
      itemClass,
      "data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10 data-[variant=destructive]:data-highlighted:text-destructive dark:data-[variant=destructive]:data-highlighted:bg-destructive/20",
      className,
    )}
    {...props}
  />
);

export const MenuGroup = (props: ComponentProps<typeof MenuPrimitive.Group>) => (
  <MenuPrimitive.Group data-slot="menu-group" {...props} />
);

/** The name of a group of entries, above them. */
export const MenuLabel = ({
  className,
  ...props
}: Styled<ComponentProps<typeof MenuPrimitive.GroupLabel>>) => (
  <MenuPrimitive.GroupLabel
    data-slot="menu-label"
    className={cn("px-1.5 py-1 text-xs font-medium text-muted-foreground", className)}
    {...props}
  />
);

export const MenuRadioGroup = (props: ComponentProps<typeof MenuPrimitive.RadioGroup>) => (
  <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />
);

/** An entry of a group of which one is picked, with a check mark at its end once picked. */
export const MenuRadioItem = ({
  className,
  children,
  ...props
}: Styled<ComponentProps<typeof MenuPrimitive.RadioItem>>) => (
  <MenuPrimitive.RadioItem
    data-slot="menu-radio-item"
    className={cn(itemClass, "pr-8", className)}
    {...props}
  >
    <span
      data-slot="menu-radio-item-indicator"
      className="pointer-events-none absolute top-1.5 right-2 flex items-center justify-center"
    >
      <MenuPrimitive.RadioItemIndicator>
        <CheckIcon />
      </MenuPrimitive.RadioItemIndicator>
    </span>
    {children}
  </MenuPrimitive.RadioItem>
);
