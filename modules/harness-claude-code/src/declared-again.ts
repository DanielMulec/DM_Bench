import type { HarnessAnswer, HarnessReport } from "@dm-bench/core/host";
import type { SlashCommand } from "@dm-bench/core/shapes";

/** What the stream keeps of what Claude Code's process declared of itself. */
export interface DeclaredByTheProcess {
  /** Takes note of what the process reported. */
  readonly seen: (report: HarnessReport) => void;
  /** What a next Turn on the process declares as it starts: what the process declared last. */
  readonly again: () => ReadonlyArray<HarnessReport>;
}

/**
 * What Claude Code's process declared of itself last: its start-up answer, with the Slash
 * Commands it reported changed since, if it reported any. Each Turn's start in the folder
 * replaces what the Host keeps there (#68), also a Turn handed to a process that runs already,
 * which gives no start-up answer of its own, so that Turn declares this again as it starts.
 */
export const declaredByTheProcess = (): DeclaredByTheProcess => {
  let answer: HarnessAnswer | undefined;
  let changed: ReadonlyArray<SlashCommand> | undefined;
  return {
    seen: (report: HarnessReport): void => {
      if (report._tag === "HarnessAnswered") {
        answer = report.answer;
        changed = undefined;
      } else if (report._tag === "SlashCommandsChanged") {
        changed = report.slashCommands;
      }
    },
    again: (): ReadonlyArray<HarnessReport> => {
      if (answer === undefined) {
        return changed === undefined
          ? []
          : [{ _tag: "SlashCommandsChanged", slashCommands: changed }];
      }
      const slashCommands = changed ?? answer.slashCommands;
      return [{ _tag: "HarnessAnswered", answer: { declare: answer.declare, slashCommands } }];
    },
  };
};
