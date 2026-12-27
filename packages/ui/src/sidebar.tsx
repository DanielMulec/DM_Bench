import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";

/**
 * shadcn/ui's Sidebar parts, as variant A of the session view's prototype draws its sidebar:
 * a head with the name and an action, groups under a label with an icon, rows of one line
 * with a mark at their end that never moves their text, and an action on a row that shows on
 * hover, on focus and while its menu is open, in place of the mark.
 */
export const Sidebar = ({ className, ...props }: ComponentProps<"nav">) => (
  <nav
    data-slot="sidebar"
    className={cn(
      "flex h-full w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground",
      className,
    )}
    {...props}
  />
);

export const SidebarHeader = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-header"
    className={cn("flex h-12 shrink-0 items-center justify-between gap-2 pr-2 pl-4", className)}
    {...props}
  />
);

export const SidebarContent = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-content"
    className={cn("min-h-0 flex-1 overflow-y-auto px-2 pb-4", className)}
    {...props}
  />
);

export const SidebarFooter = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-footer"
    className={cn(
      "flex min-h-12 shrink-0 items-center gap-2 border-t border-sidebar-border px-4",
      className,
    )}
    {...props}
  />
);

/** A group of rows, such as a Project's Sessions, under its label. */
export const SidebarGroup = ({ className, ...props }: ComponentProps<"li">) => (
  <li
    data-slot="sidebar-group"
    className={cn("group/sidebar-group mt-4 first:mt-1", className)}
    {...props}
  />
);

/** The label of a group: an icon, its name and an action at its end. */
export const SidebarGroupLabel = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="sidebar-group-label"
    className={cn(
      "flex h-7 items-center gap-2 pr-1 pl-2 text-[13px] text-muted-foreground [&>svg]:size-3.5 [&>svg]:shrink-0",
      className,
    )}
    {...props}
  />
);

export const SidebarMenu = ({ className, ...props }: ComponentProps<"ul">) => (
  <ul data-slot="sidebar-menu" className={cn("flex flex-col", className)} {...props} />
);

export const SidebarMenuItem = ({ className, ...props }: ComponentProps<"li">) => (
  <li
    data-slot="sidebar-menu-item"
    className={cn("group/menu-item relative flex h-8 items-center max-md:h-11", className)}
    {...props}
  />
);

/**
 * The look of a row's main control, a link or a field: one line, its text indented under the
 * group's label, its end for the mark, which gives way to the row's action while that shows,
 * and the ring of the interface on focus.
 */
export const sidebarMenuButtonClass =
  "flex h-8 w-full min-w-0 items-center gap-2 rounded-md pr-2 pl-[1.875rem] text-left text-[13px] outline-none transition-colors group-focus-within/menu-item:pr-8 group-hover/menu-item:bg-sidebar-accent/60 group-hover/menu-item:pr-8 group-has-data-popup-open/menu-item:pr-8 focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground max-md:h-11 max-md:text-sm pointer-coarse:pr-9";

/** The end of a row, for its mark, which the row's action covers while it shows. */
export const SidebarMenuMark = ({ className, ...props }: ComponentProps<"span">) => (
  <span
    data-slot="sidebar-menu-mark"
    className={cn(
      "flex shrink-0 items-center justify-end transition-opacity group-focus-within/menu-item:opacity-0 group-hover/menu-item:opacity-0 group-has-data-popup-open/menu-item:opacity-0 pointer-coarse:opacity-100",
      className,
    )}
    {...props}
  />
);

/** The action of a row, at its end: shown on hover, on focus and while its menu is open. */
export const sidebarMenuActionClass =
  "absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-0 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100";
