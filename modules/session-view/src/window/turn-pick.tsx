import { text } from "@dm-bench/core/texts";
import type { TextKey } from "@dm-bench/core/texts";
import { TurnId } from "@dm-bench/core/shapes";
import type { BackgroundTaskKind, ChangedTurn, HarnessDescription } from "@dm-bench/core/shapes";
import { Select } from "@dm-bench/ui/select";

const afterTexts = {
  command: "session.changes.after.command",
} as const satisfies Record<BackgroundTaskKind, TextKey>;

const turnLabel = (turn: ChangedTurn, harness: HarnessDescription | null): string => {
  const number = String(turn.number);
  const { opening } = turn;
  if (opening._tag === "OpenedByMessage") {
    return opening.begins === ""
      ? text("session.changes.turnNumber", { number })
      : text("session.changes.turnBegins", { number, begins: opening.begins });
  }
  if (opening.after !== null) {
    return text(afterTexts[opening.after], { number });
  }
  return harness === null
    ? text("session.changes.wentOnByItselfUnnamed", { number })
    : text("session.changes.wentOnByItself", { number, harness: harness.name });
};

/** The pick of the Session's Turns that changed files, in the diff panel's head. */
export const TurnPick = ({
  turns,
  at,
  harness,
  onPick,
}: {
  readonly turns: ReadonlyArray<ChangedTurn>;
  /** The Turn the panel shows. */
  readonly at: TurnId;
  readonly harness: HarnessDescription | null;
  readonly onPick: (turn: TurnId) => void;
}) => (
  <Select
    label={text("session.changes.turn")}
    value={at}
    options={turns.map((turn) => ({ value: turn.id, label: turnLabel(turn, harness) }))}
    onPick={(picked) => onPick(TurnId.make(picked))}
    className="flex-1"
  />
);
