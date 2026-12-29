import { Select as SelectPrimitive } from "@base-ui/react/select";

import { cn } from "./class-names.ts";
import { CheckIcon, ChevronDownIcon } from "./icons.ts";

interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: string;
}

/**
 * A pick of one entry from a list, as Variant A draws its pick of a Turn: the picked entry's
 * words, dimmed and cut to the width, with a chevron at the end, which opens the list in a
 * layer below it; the picked entry has a check mark. It takes the room its place gives it.
 */
export const Select = <V extends string>({
  label,
  value,
  options,
  onPick,
  describedBy,
  className,
}: {
  /** Its name, which a screen reader reads, for the pick and for its list. */
  readonly label: string;
  /** The id of what says more of it, which a screen reader reads after its name. */
  readonly describedBy?: string | undefined;
  readonly value: V;
  readonly options: ReadonlyArray<SelectOption<V>>;
  readonly onPick: (value: V) => void;
  readonly className?: string;
}) => (
  <SelectPrimitive.Root
    items={options}
    value={value}
    onValueChange={(picked) => {
      if (picked !== null) {
        onPick(picked);
      }
    }}
  >
    <SelectPrimitive.Trigger
      aria-label={label}
      aria-describedby={describedBy}
      data-slot="select-trigger"
      className={cn(
        "flex h-8 min-w-0 items-center gap-1 rounded-md bg-transparent px-1 text-left text-[13px] text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:text-foreground",
        className,
      )}
    >
      <SelectPrimitive.Value className="min-w-0 flex-1 truncate" />
      <SelectPrimitive.Icon className="flex shrink-0">
        <ChevronDownIcon aria-hidden className="size-4" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        className="isolate z-50 outline-none"
        alignItemWithTrigger={false}
        align="start"
        side="bottom"
        sideOffset={4}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className="max-h-(--available-height) w-(--anchor-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0"
        >
          <SelectPrimitive.List aria-label={label}>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                label={option.label}
                data-slot="select-item"
                className="relative flex min-h-8 cursor-default items-center rounded-md py-1 pr-8 pl-1.5 text-[13px] outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
              >
                <SelectPrimitive.ItemText className="min-w-0 truncate">
                  {option.label}
                </SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="pointer-events-none absolute right-2 flex items-center">
                  <CheckIcon aria-hidden className="size-4" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  </SelectPrimitive.Root>
);
