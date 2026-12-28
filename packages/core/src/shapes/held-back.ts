import { slashCommandNameOf } from "./harness-description.ts";
import type { SlashCommand } from "./slash-commands.ts";

const alwaysHeldBack: ReadonlySet<string> = new Set(["clear"]);

const heldBackUnlessTheUsers: ReadonlySet<string> = new Set(["new", "reset"]);

const isTheUsersOwn = (name: string, declared: ReadonlyArray<SlashCommand>): boolean =>
  declared.some(
    (command) =>
      command.origin === "user" &&
      [command.name, ...command.otherNames].some((own) => own.toLowerCase() === name),
  );

const isHeldBack = (name: string, declared: ReadonlyArray<SlashCommand>): boolean =>
  alwaysHeldBack.has(name) || (heldBackUnlessTheUsers.has(name) && !isTheUsersOwn(name, declared));

/**
 * The command DM Bench holds back that the message starts with, by its name without the slash,
 * or null; a message that starts with one is neither sent nor saved.
 */
export const heldBackCommandOf = (
  message: string,
  declared: ReadonlyArray<SlashCommand>,
): string | null => {
  const name = slashCommandNameOf(message)?.toLowerCase();
  return name !== undefined && isHeldBack(name, declared) ? name : null;
};

/**
 * Whether the menu of Slash Commands lists the command: every command but one whose name DM Bench
 * holds back, with the Slash Commands the Harness `declared`, so that a `/new` of the user's own
 * is listed.
 */
export const listedInTheMenu = (
  command: SlashCommand,
  declared: ReadonlyArray<SlashCommand>,
): boolean => !isHeldBack(command.name.toLowerCase(), declared);
