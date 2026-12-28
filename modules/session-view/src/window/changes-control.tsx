import { text } from "@dm-bench/core/texts";
import type { ChangedTurns } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { FileDiffIcon } from "@dm-bench/ui/icons";

/**
 * The "Changes" control at the right end of the Session's head: disabled while the Session has
 * no Turn that changed files, with the reason on hover when its folder is no Git repository,
 * and pressed while the diff panel is open.
 */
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
  const disabled = (listed?.turns.length ?? 0) === 0;
  const reason =
    disabled && listed?.notARepository === true ? text("session.changes.noRepository") : undefined;
  return (
    <span title={reason} className="flex shrink-0">
      <Button
        variant="ghost"
        size="sm"
        className="text-muted-foreground max-md:size-10"
        disabled={disabled}
        aria-pressed={pressed}
        aria-description={reason}
        onClick={onToggle}
      >
        <FileDiffIcon aria-hidden />
        <span className="max-md:sr-only">{text("session.changes.panel")}</span>
      </Button>
    </span>
  );
};
