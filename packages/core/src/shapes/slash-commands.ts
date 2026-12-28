import { Schema } from "effect";

/**
 * The most a Harness Adapter takes in of a Harness's Slash Commands: how many, and how many
 * characters each text holds.
 */
export const slashCommandLimits = {
  commands: 1000,
  name: 200,
  description: 200,
  argumentHint: 100,
} as const;

const textOfAtMost = (characters: number) =>
  Schema.String.check(Schema.isMaxCodePoints(characters));

/**
 * A Slash Command a Harness takes in a Working Folder, as its Harness Adapter declares it; its
 * texts are in the Harness's words, and empty where it gives none.
 */
export class SlashCommand extends Schema.Class<SlashCommand, { readonly brand: unique symbol }>(
  "SlashCommand",
)({
  /** Without the slash. */
  name: textOfAtMost(slashCommandLimits.name),
  description: textOfAtMost(slashCommandLimits.description),
  argumentHint: textOfAtMost(slashCommandLimits.argumentHint),
  /** Each runs the same command. */
  otherNames: Schema.Array(textOfAtMost(slashCommandLimits.name)),
  /** `user` for one of a project or a plugin. */
  origin: Schema.Literals(["harness", "user"]),
}) {}

/** The Slash Commands a Harness declares: at most `slashCommandLimits.commands`, in its order. */
export const SlashCommands = Schema.Array(SlashCommand).check(
  Schema.isMaxLength(slashCommandLimits.commands),
);

const cutTo = (words: string, characters: number): string => {
  const kept = Array.from(words);
  return kept.length <= characters ? words : kept.slice(0, characters).join("");
};

/**
 * The Slash Commands of what a Harness listed, cut to `slashCommandLimits` where they enter DM
 * Bench: the first ones in the Harness's order, each text cut at its limit.
 */
export const withinSlashCommandLimits = (
  listed: ReadonlyArray<ConstructorParameters<typeof SlashCommand>[0]>,
): ReadonlyArray<SlashCommand> =>
  listed.slice(0, slashCommandLimits.commands).map(
    (command) =>
      new SlashCommand({
        name: cutTo(command.name, slashCommandLimits.name),
        description: cutTo(command.description, slashCommandLimits.description),
        argumentHint: cutTo(command.argumentHint, slashCommandLimits.argumentHint),
        otherNames: command.otherNames.map((name) => cutTo(name, slashCommandLimits.name)),
        origin: command.origin,
      }),
  );
