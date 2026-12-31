import { Logger } from "effect";

/** What was logged while `keepingTheLog` was provided, a line for each message; a test empties it. */
export const logged: Array<string> = [];

const keepLogged = Logger.make(({ message }) => {
  const parts: ReadonlyArray<unknown> = Array.isArray(message) ? message : [message];
  logged.push(parts.map((part) => JSON.stringify(part)).join(" "));
});

export const keepingTheLog = Logger.layer([keepLogged], { mergeWithExisting: true });
