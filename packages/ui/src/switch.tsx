/**
 * shadcn/ui's Switch on Base UI's Switch: a setting that is on or off, as a pill track with a
 * thumb that slides; and the same setting drawn as a pill with words, as the message box's
 * switches are, which shows that it is on by its colour.
 */
import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ComponentProps } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";

type SwitchProps = Omit<ComponentProps<typeof SwitchPrimitive.Root>, "className" | "children"> & {
  readonly className?: string;
};

export const Switch = ({ className, ...props }: SwitchProps) => (
  <SwitchPrimitive.Root
    data-slot="switch"
    className={cn(
      "peer inline-flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent p-px transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 data-unchecked:bg-input dark:data-unchecked:bg-input/80",
      className,
    )}
    {...props}
  >
    <SwitchPrimitive.Thumb
      data-slot="switch-thumb"
      className="pointer-events-none block size-4 rounded-full bg-background shadow-sm ring-0 transition-transform data-checked:translate-x-[calc(100%-2px)] data-unchecked:translate-x-0 dark:data-checked:bg-primary-foreground dark:data-unchecked:bg-foreground"
    />
  </SwitchPrimitive.Root>
);

/** A switch drawn as a pill with an icon and words, filled while it is on. */
export const SwitchPill = ({
  className,
  ...props
}: Styled<ComponentProps<typeof SwitchPrimitive.Root>>) => (
  <SwitchPrimitive.Root
    data-slot="switch-pill"
    nativeButton
    render={<button type="button" />}
    className={cn(
      "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2 text-[13px] text-muted-foreground transition-colors outline-none select-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 data-checked:bg-waiting/12 data-checked:text-waiting-foreground data-checked:hover:bg-waiting/20 dark:hover:bg-muted/50 [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
      className,
    )}
    {...props}
  />
);
