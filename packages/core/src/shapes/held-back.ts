import type { SlashCommand } from "./slash-commands.ts";

const alwaysHeldBack: ReadonlySet<string> = new Set(["clear"]);

const heldBackUnlessTheUsers: ReadonlySet<string> = new Set(["new", "reset"]);

const firstWord = (message: string): string | undefined =>
  /^\/([^\s/]+)(?:\s|$)/u.exec(message.trimStart())?.[1]?.toLowerCase();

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
 * or null when it starts with none: `/clear`, with or without words after it, always; and
 * `/new` and `/reset`, unless the Harness declares a command or skill of the user's own under
 * that name, among the Slash Commands it `declared`. A held-back command is neither sent nor
 * saved, since DM Bench cannot follow the fresh conversation it would start yet; a new Session
 * gives one.
 */
export const heldBackCommandOf = (
  message: string,
  declared: ReadonlyArray<SlashCommand>,
): string | null => {
  const name = firstWord(message);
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
