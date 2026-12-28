import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";

/**
 * A list of options drawn as a menu's entries, for a field that keeps the focus and moves the
 * active option itself, as a combobox does: the field names the list by its id and the active
 * option by its own.
 */
export const Listbox = ({ className, ...props }: Styled<ComponentProps<"div">>) => (
  <div
    role="listbox"
    data-slot="listbox"
    className={cn(
      "overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10",
      className,
    )}
    {...props}
  />
);

/**
 * An option of the list, highlighted while it is the `active` one. A press on it leaves the
 * focus in the field.
 */
export const ListboxOption = ({
  active,
  className,
  ...props
}: Styled<ComponentProps<"div">> & { readonly active: boolean }) => (
  <div
    role="option"
    aria-selected={active}
    data-slot="listbox-option"
    data-active={active ? "" : undefined}
    className={cn(
      "relative flex min-w-0 cursor-default items-baseline gap-2 rounded-md px-2 py-1.5 select-none data-active:bg-accent data-active:text-accent-foreground",
      className,
    )}
    onMouseDown={(event) => event.preventDefault()}
    {...props}
  />
);

/** What the list says in place of its options while it has none. */
export const ListboxEmpty = ({ className, ...props }: Styled<ComponentProps<"p">>) => (
  <p
    data-slot="listbox-empty"
    className={cn("px-2 py-1.5 text-pretty text-muted-foreground", className)}
    {...props}
  />
);
