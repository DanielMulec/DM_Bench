import { Checkbox } from "@base-ui/react/checkbox";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "./class-names.ts";
import type { Styled } from "./class-names.ts";
import { CheckIcon } from "./icons.ts";

const cardClass =
  "group/choice relative flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-input px-3 py-2 text-start text-sm transition-colors select-none hover:bg-muted/50 has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-data-checked:border-primary/40 has-data-checked:bg-muted dark:bg-input/20 dark:has-data-checked:bg-muted data-invalid:border-destructive";

const markClass =
  "mt-0.5 flex size-4 shrink-0 items-center justify-center border border-input outline-none data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:bg-input/30 dark:data-checked:bg-primary";

/**
 * What every choice of a question is told: the element that names it, and the one that
 * describes it. A choice is a card the whole width of its question, on Base UI's Radio or
 * Checkbox, in the style of Variant A: a round or square mark at its start and its words
 * beside it, filled once picked, in the colour of an error while its question still wants an
 * answer it was asked for.
 */
interface ChoiceProps {
  readonly labelledBy: string;
  readonly describedBy?: string | undefined;
  /** Whether the question the choice belongs to still wants an answer it was asked for. */
  readonly invalid?: boolean | undefined;
  /** The choice's words, beside its mark. */
  readonly children: ReactNode;
}

/** A group of choices of which one is picked. */
export const ChoiceRadioGroup = ({
  className,
  ...props
}: Styled<ComponentProps<typeof RadioGroup>>) => (
  <RadioGroup
    data-slot="choice-group"
    className={cn("grid min-w-0 gap-1.5", className)}
    {...props}
  />
);

const ChoiceCard = ({
  mark,
  invalid,
  children,
}: {
  readonly mark: ReactNode;
  readonly invalid: boolean | undefined;
  readonly children: ReactNode;
}) => (
  <label data-slot="choice" data-invalid={invalid === true || undefined} className={cardClass}>
    {mark}
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-snug">{children}</span>
  </label>
);

/** A choice of a group of which one is picked. */
export const ChoiceRadio = ({
  value,
  labelledBy,
  describedBy,
  invalid,
  children,
}: ChoiceProps & { readonly value: string }) => (
  <ChoiceCard
    invalid={invalid}
    mark={
      <Radio.Root
        value={value}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className={cn(markClass, "rounded-full")}
      >
        <Radio.Indicator className="size-2 rounded-full bg-primary-foreground data-unchecked:hidden" />
      </Radio.Root>
    }
  >
    {children}
  </ChoiceCard>
);

/** A choice of which several may be picked. */
export const ChoiceCheckbox = ({
  checked,
  onCheckedChange,
  labelledBy,
  describedBy,
  invalid,
  children,
}: ChoiceProps & {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) => (
  <ChoiceCard
    invalid={invalid}
    mark={
      <Checkbox.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className={cn(markClass, "rounded-[4px]")}
      >
        <Checkbox.Indicator className="flex data-unchecked:hidden">
          <CheckIcon className="size-3.5" />
        </Checkbox.Indicator>
      </Checkbox.Root>
    }
  >
    {children}
  </ChoiceCard>
);
