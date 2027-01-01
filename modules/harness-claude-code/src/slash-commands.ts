import { withinSlashCommandLimits } from "@dm-bench/core/shapes";
import type { SlashCommand } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

import { ClaudeCodeCommand } from "./agent-sdk.ts";

export const slashCommandsOf = (
  commands: ReadonlyArray<ClaudeCodeCommand>,
): ReadonlyArray<SlashCommand> =>
  withinSlashCommandLimits(
    commands.map((command) => ({
      name: command.name,
      description: command.description ?? "",
      argumentHint: command.argumentHint ?? "",
      otherNames: command.aliases ?? [],
      origin: command.builtin === true ? "harness" : "user",
    })),
  );

const decodeCommandsChanged = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.Literal("commands_changed"),
    commands: Schema.Array(ClaudeCodeCommand),
  }),
);

export const changedSlashCommands = (
  message: unknown,
): Option.Option<ReadonlyArray<SlashCommand>> =>
  Option.map(decodeCommandsChanged(message), ({ commands }) => slashCommandsOf(commands));
