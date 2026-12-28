import { SlashCommand, slashCommandLimits, withinSlashCommandLimits } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

import { ClaudeCodeCommand } from "./agent-sdk.ts";

/**
 * The Slash Commands of Claude Code's commands, in its order, cut to the limits where they
 * enter: a command Claude Code marks as its own is the Harness's, any other the user's.
 */
export const slashCommandsOf = (
  commands: ReadonlyArray<ClaudeCodeCommand>,
): ReadonlyArray<SlashCommand> =>
  withinSlashCommandLimits(
    commands.slice(0, slashCommandLimits.commands).map(
      (command) =>
        new SlashCommand({
          name: command.name,
          description: command.description ?? "",
          argumentHint: command.argumentHint ?? "",
          otherNames: command.aliases ?? [],
          origin: command.builtin === true ? "harness" : "user",
        }),
    ),
  );

const decodeCommandsChanged = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.Literal("commands_changed"),
    commands: Schema.Array(ClaudeCodeCommand),
  }),
);

/**
 * The Slash Commands of Claude Code's message that its commands changed, which lists all of
 * them; none for any other message.
 */
export const changedSlashCommands = (
  message: unknown,
): Option.Option<ReadonlyArray<SlashCommand>> =>
  Option.map(decodeCommandsChanged(message), ({ commands }) => slashCommandsOf(commands));
