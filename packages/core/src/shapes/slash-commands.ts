import { Schema } from "effect";

/**
 * The most a Harness Adapter takes in of a Harness's Slash Commands: how many, and how many
 * characters a name, each other name too, a description and a hint for the arguments hold.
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
 * A Slash Command a Harness takes in a Working Folder, as its Harness Adapter declares it: its
 * name, without the slash, the description and the hint for its arguments in the Harness's
 * words, empty where it gives none, its other names, which run the same command, and whose it
 * is: the Harness's own, or the user's, as a project's or a plugin's. Each text is within
 * `slashCommandLimits`.
 */
export class SlashCommand extends Schema.Class<SlashCommand, { readonly brand: unique symbol }>(
  "SlashCommand",
)({
  name: textOfAtMost(slashCommandLimits.name),
  description: textOfAtMost(slashCommandLimits.description),
  argumentHint: textOfAtMost(slashCommandLimits.argumentHint),
  otherNames: Schema.Array(textOfAtMost(slashCommandLimits.name)),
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
