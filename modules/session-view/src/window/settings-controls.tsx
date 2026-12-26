/**
 * What the Session is set to, in the message box: a choice list for each Harness Option the
 * Harness Adapter declares, with Default first, the picker of the Permission Modes and the
 * Plan switch beside them, each drawn only from what the Harness Adapter declares. While they
 * cannot be changed, they are greyed out with the reason, and so is a Permission Mode the
 * picks cannot run.
 */
import { text } from "@dm-bench/core/texts";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type { HarnessOption, SettingsChange, SettingsOfSession } from "@dm-bench/core/shapes";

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

// The choice list names a value of the Harness by its place, so that no id of the Harness's,
// not even an empty one, can stand for Default, which has a name of its own.
const onDefault = "default";
const placeOf = (index: number) => `value-${index}`;

const selectClass = "rounded-md border border-border bg-background px-2 py-1 disabled:opacity-50";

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
}) => (
  <select
    aria-label={optionName(option)}
    aria-description={lockedBecause}
    title={lockedBecause}
    value={
      picked === undefined ? onDefault : placeOf(option.values.findIndex(({ id }) => id === picked))
    }
    disabled={lockedBecause !== undefined}
    onChange={(event) => {
      const value =
        option.values.find((_, index) => placeOf(index) === event.target.value)?.id ?? null;
      onChange({ picks: { [option.id]: value } });
    }}
    className={selectClass}
  >
    <option value={onDefault}>{text("session.option.default")}</option>
    {option.values.map((value, index) => (
      <option key={placeOf(index)} value={placeOf(index)}>
        {value.name}
      </option>
    ))}
  </select>
);

export const SettingsControls = ({ lockedBecause, onChange, shown }: SettingsControlsProps) => {
  const { declared, settings } = shown;
  const locked = lockedBecause !== undefined;
  const unsupported = text("session.permissionMode.unsupported");
  return (
    <div data-session-settings="" className="flex flex-wrap items-center gap-3 text-sm">
      {declared.options.map((option) => (
        <OptionPicker
          key={option.id}
          option={option}
          picked={settings.picks[option.id]}
          lockedBecause={lockedBecause}
          onChange={onChange}
        />
      ))}
      {declared.permissionModes.length === 0 ? null : (
        <select
          aria-label={text("session.permissionMode")}
          aria-description={lockedBecause}
          title={lockedBecause}
          value={settings.permissionMode}
          disabled={locked}
          onChange={(event) => {
            const permissionMode = declared.permissionModes.find(
              (mode) => mode === event.target.value,
            );
            if (permissionMode !== undefined) {
              onChange({ permissionMode });
            }
          }}
          className={selectClass}
        >
          {declared.permissionModes.map((mode) => {
            const cannotRun = declared.unsupportedModes.includes(mode);
            return (
              <option
                key={mode}
                value={mode}
                disabled={cannotRun}
                aria-description={cannotRun ? unsupported : undefined}
                title={cannotRun ? unsupported : undefined}
              >
                {text(`session.permissionMode.${mode}`)}
              </option>
            );
          })}
        </select>
      )}
      {declared.plan ? (
        <label className="flex items-center gap-1.5 has-disabled:opacity-50">
          <input
            type="checkbox"
            role="switch"
            aria-description={lockedBecause}
            title={lockedBecause}
            checked={settings.plan}
            disabled={locked}
            onChange={(event) => onChange({ plan: event.target.checked })}
          />
          {text("session.plan")}
        </label>
      ) : null}
    </div>
  );
};
