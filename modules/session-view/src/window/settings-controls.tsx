/**
 * What the Session is set to, in the message box, as variant A of the session view's prototype
 * draws it: small ghost pills that each open a menu, one for each Harness Option the Harness
 * Adapter declares, with Default first, and one for the Permission Modes, and Plan as a pill
 * that is filled while it is on, each drawn only from what the Harness Adapter declares. Each
 * pill shows what is picked, a thinking level in the interface's own words, and the option's
 * name while Default is. While they cannot be changed, they are greyed out with the reason,
 * and so is a Permission Mode the picks cannot run.
 */
import { text } from "@dm-bench/core/texts";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type {
  HarnessOption,
  OptionValue,
  SettingsChange,
  SettingsOfSession,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ChevronDownIcon, ClipboardListIcon, ShieldIcon } from "@dm-bench/ui/icons";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@dm-bench/ui/menu";
import { SwitchPill } from "@dm-bench/ui/switch";
import type { ReactNode } from "react";

export interface SettingsControlsProps {
  readonly shown: SettingsOfSession;
  /** Why what the Session is set to cannot be changed now, or undefined when it can. */
  readonly lockedBecause: string | undefined;
  readonly onChange: (change: SettingsChange) => void;
}

// The interface's own words for the two options every Harness has, and the Harness's own
// name for any other, or its id when the Harness gives none.
const optionName = (option: HarnessOption): string => {
  switch (option.id) {
    case modelOption:
      return text("session.model");
    case thinkingLevelOption:
      return text("session.thinkingLevel");
    default:
      return option.name ?? option.id;
  }
};

// The interface's own words for the thinking levels Harnesses share, by their id.
const thinkingLevelWords = {
  low: "session.thinkingLevel.low",
  medium: "session.thinkingLevel.medium",
  high: "session.thinkingLevel.high",
  xhigh: "session.thinkingLevel.xhigh",
  max: "session.thinkingLevel.max",
} as const;

const isSharedLevel = (id: string): id is keyof typeof thinkingLevelWords =>
  Object.hasOwn(thinkingLevelWords, id);

// The name the interface shows for a value of the option: its own words for a thinking level
// Harnesses share, and the Harness's own name for any other.
const valueName = (option: HarnessOption, value: OptionValue): string =>
  option.id === thinkingLevelOption && isSharedLevel(value.id)
    ? text(thinkingLevelWords[value.id])
    : value.name;

// The menu names a value of the Harness by its place, so that no id of the Harness's, not
// even an empty one, can stand for Default, which has a name of its own.
const onDefault = "default";
const placeOf = (index: number) => `value-${index}`;

/**
 * A pill that opens a menu of the values of one setting under the setting's name: what is
 * picked and a chevron, named for a screen reader by the setting and what is picked.
 */
const PickerPill = ({
  name,
  picked,
  shown,
  icon,
  lockedBecause,
  children,
}: {
  readonly name: string;
  /** The name of what is picked. */
  readonly picked: string;
  /** What the pill shows. */
  readonly shown: string;
  readonly icon?: ReactNode;
  readonly lockedBecause: string | undefined;
  /** The menu's entries. */
  readonly children: ReactNode;
}) => (
  <Menu>
    <MenuTrigger
      disabled={lockedBecause !== undefined}
      aria-label={text("session.option.picked", { option: name, value: picked })}
      aria-description={lockedBecause}
      title={lockedBecause ?? text("session.option.picked", { option: name, value: picked })}
      render={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 min-w-0 gap-1.5 px-2 text-[13px] font-normal text-muted-foreground"
        />
      }
    >
      {icon}
      <span className="truncate">{shown}</span>
      <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
    </MenuTrigger>
    <MenuContent side="top" className="w-60">
      <MenuGroup>
        <MenuLabel>{name}</MenuLabel>
        {children}
      </MenuGroup>
    </MenuContent>
  </Menu>
);

const OptionPicker = ({
  lockedBecause,
  onChange,
  option,
  picked,
}: {
  readonly option: HarnessOption;
  readonly picked: string | undefined;
  readonly lockedBecause: string | undefined;
  readonly onChange: (change: SettingsChange) => void;
}) => {
  const name = optionName(option);
  const value = option.values.find(({ id }) => id === picked);
  const shownName = value === undefined ? undefined : valueName(option, value);
  return (
    <PickerPill
      name={name}
      picked={shownName ?? text("session.option.default")}
      shown={shownName ?? text("session.option.defaultOf", { option: name })}
      lockedBecause={lockedBecause}
    >
      <MenuRadioGroup
        value={value === undefined ? onDefault : placeOf(option.values.indexOf(value))}
        onValueChange={(place) => {
          const chosen = option.values.find((_, index) => placeOf(index) === place)?.id ?? null;
          onChange({ picks: { [option.id]: chosen } });
        }}
      >
        <MenuRadioItem value={onDefault} closeOnClick>
          {text("session.option.default")}
        </MenuRadioItem>
        {option.values.map((entry, index) => (
          <MenuRadioItem key={placeOf(index)} value={placeOf(index)} closeOnClick>
            {valueName(option, entry)}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </PickerPill>
  );
};

const PermissionModePicker = ({ shown, lockedBecause, onChange }: SettingsControlsProps) => {
  const { declared, settings } = shown;
  const unsupported = text("session.permissionMode.unsupported");
  const current = text(`session.permissionMode.${settings.permissionMode}`);
  return (
    <PickerPill
      name={text("session.permissionMode")}
      picked={current}
      shown={current}
      icon={<ShieldIcon aria-hidden className="size-3.5" />}
      lockedBecause={lockedBecause}
    >
      <MenuRadioGroup
        value={settings.permissionMode}
        onValueChange={(picked) => {
          const permissionMode = declared.permissionModes.find((mode) => mode === picked);
          if (permissionMode !== undefined) {
            onChange({ permissionMode });
          }
        }}
      >
        {declared.permissionModes.map((mode) => {
          const cannotRun = declared.unsupportedModes.includes(mode);
          return (
            <MenuRadioItem
              key={mode}
              value={mode}
              closeOnClick
              disabled={cannotRun}
              aria-description={cannotRun ? unsupported : undefined}
              title={cannotRun ? unsupported : undefined}
            >
              {text(`session.permissionMode.${mode}`)}
            </MenuRadioItem>
          );
        })}
      </MenuRadioGroup>
    </PickerPill>
  );
};

/** The Permission Mode and Plan, at the message box's start. */
export const ModeControls = ({ lockedBecause, onChange, shown }: SettingsControlsProps) => {
  const { declared, settings } = shown;
  return (
    <>
      {declared.permissionModes.length === 0 ? null : (
        <PermissionModePicker shown={shown} lockedBecause={lockedBecause} onChange={onChange} />
      )}
      {declared.plan ? (
        <SwitchPill
          aria-description={lockedBecause}
          title={lockedBecause}
          checked={settings.plan}
          disabled={lockedBecause !== undefined}
          onCheckedChange={(plan) => onChange({ plan })}
        >
          <ClipboardListIcon aria-hidden />
          {text("session.plan")}
        </SwitchPill>
      ) : null}
    </>
  );
};

/** The Harness Options, at the message box's end, beside Send. */
export const OptionControls = ({ lockedBecause, onChange, shown }: SettingsControlsProps) => (
  <>
    {shown.declared.options.map((option) => (
      <OptionPicker
        key={option.id}
        option={option}
        picked={shown.settings.picks[option.id]}
        lockedBecause={lockedBecause}
        onChange={onChange}
      />
    ))}
  </>
);
