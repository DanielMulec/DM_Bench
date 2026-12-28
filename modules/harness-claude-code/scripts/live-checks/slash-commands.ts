import { foldersOwnCommand } from "../journey.ts";
import { heldOf } from "../held.ts";
import type { JourneyOptions, JourneyResult } from "../journey-types.ts";
import { completedTurn, processChecks, streamChecks, textOf } from "./check.ts";
import type { Check } from "./check.ts";

/** The scratch folder's own command, sent with a name as its argument. */
export const ownCommandSent = [`/${foldersOwnCommand.name} Ada`];

export const ownCommandOptions: JourneyOptions = { ownCommand: true };

// Commands of Claude Code's own that every Claude Code takes under the Agent SDK (#68).
const claudeCodesOwn = ["compact", "context"];

/**
 * The Slash Commands Claude Code declared without a message in a scratch folder with a command
 * of its own, and that command sent.
 */
export const slashCommandChecks = (result: JourneyResult): ReadonlyArray<Check> => {
  const declared = result.declaredAtStart?.declared.slashCommands ?? [];
  const own = declared.find(({ name }) => name === foldersOwnCommand.name);
  const answer = [...heldOf(result.updates).items.values()].map(textOf).join("\n");
  return [
    ...streamChecks(result),
    [
      "the Slash Commands asked without a message hold the scratch folder's own command, as the user's, with its description and the hint for its arguments",
      own !== undefined &&
        own.origin === "user" &&
        own.description.startsWith(foldersOwnCommand.description) &&
        own.argumentHint === foldersOwnCommand.argumentHint,
    ],
    [
      `they hold Claude Code's own commands, ${claudeCodesOwn.map((name) => `/${name}`).join(" and ")} among them, as the Harness's`,
      claudeCodesOwn.every((name) =>
        declared.some((command) => command.name === name && command.origin === "harness"),
      ),
    ],
    completedTurn(result, "the Turn of the folder's own command ended as completed"),
    ["Claude Code ran the folder's own command: it greeted Ada", /hello/iu.test(answer)],
    ...processChecks(result),
  ];
};
