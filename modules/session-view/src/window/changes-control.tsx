import { text } from "@dm-bench/core/texts";
import type { ChangedTurns } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { FileDiffIcon } from "@dm-bench/ui/icons";

export const ChangesControl = ({
  listed,
  pressed,
  onToggle,
}: {
  /** The Session's Turns that changed files, as the Host told them; none until it has. */
  readonly listed: ChangedTurns | undefined;
  readonly pressed: boolean;
  readonly onToggle: () => void;
}) => {
  const reason = listed?.notARepository === true ? text("session.changes.noRepository") : undefined;
  const disabled = reason !== undefined || (listed?.turns.length ?? 0) === 0;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-muted-foreground data-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground aria-disabled:active:translate-y-0 max-md:size-10"
      disabled={disabled}
      focusableWhenDisabled={reason !== undefined}
      aria-pressed={pressed}
      aria-description={reason}
      title={reason}
      onClick={disabled ? undefined : onToggle}
    >
      <FileDiffIcon aria-hidden />
      <span className="max-md:sr-only">{text("session.changes.panel")}</span>
    </Button>
  );
};
