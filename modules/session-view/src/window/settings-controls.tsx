/**
 * What the Session is set to, in the message box: the picker of the Permission Modes and the
 * Plan switch beside it, each drawn only from what the Harness Adapter declares. While they
 * cannot be changed, they are greyed out with the reason.
 */
import { text } from "@dm-bench/core/texts";
import type { SettingsOfSession } from "@dm-bench/core/shapes";

import type { SettingsChange } from "../client.ts";

export interface SettingsControlsProps {
  readonly shown: SettingsOfSession;
  /** Why what the Session is set to cannot be changed now, or undefined when it can. */
  readonly lockedBecause: string | undefined;
  readonly onChange: (change: SettingsChange) => void;
}

export const SettingsControls = ({ lockedBecause, onChange, shown }: SettingsControlsProps) => {
  const { declared, settings } = shown;
  const locked = lockedBecause !== undefined;
  return (
    <div data-session-settings="" className="flex items-center gap-3 text-sm">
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
          className="rounded-md border border-border bg-background px-2 py-1 disabled:opacity-50"
        >
          {declared.permissionModes.map((mode) => (
            <option key={mode} value={mode}>
              {text(`session.permissionMode.${mode}`)}
            </option>
          ))}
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
