import { Schema } from "effect";

/**
 * A Slash Command a Harness takes in a Working Folder, as its Harness Adapter declares it: its
 * name, without the slash, the description and the hint for its arguments in the Harness's
 * words, empty where it gives none, its other names, which run the same command, and whose it
 * is: the Harness's own, or the user's, as a project's or a plugin's.
 */
export class SlashCommand extends Schema.Class<SlashCommand, { readonly brand: unique symbol }>(
  "SlashCommand",
)({
  name: Schema.String,
  description: Schema.String,
  argumentHint: Schema.String,
  otherNames: Schema.Array(Schema.String),
  origin: Schema.Literals(["harness", "user"]),
}) {}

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

const cutTo = (words: string, characters: number): string => {
  const kept = Array.from(words);
  return kept.length <= characters ? words : kept.slice(0, characters).join("");
};

/**
 * The Slash Commands cut to `slashCommandLimits`, where they enter DM Bench: the first ones in
 * the Harness's order, each text cut at its limit.
 */
export const withinSlashCommandLimits = (
  commands: ReadonlyArray<SlashCommand>,
): ReadonlyArray<SlashCommand> =>
  commands.slice(0, slashCommandLimits.commands).map(
    (command) =>
      new SlashCommand({
        name: cutTo(command.name, slashCommandLimits.name),
        description: cutTo(command.description, slashCommandLimits.description),
        argumentHint: cutTo(command.argumentHint, slashCommandLimits.argumentHint),
        otherNames: command.otherNames.map((name) => cutTo(name, slashCommandLimits.name)),
        origin: command.origin,
      }),
  );
