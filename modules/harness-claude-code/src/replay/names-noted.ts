import { Effect } from "effect";

/**
 * A name the Harness Adapter gave one of Claude Code's conversations, as a playback notes it: a
 * query started with it, it was written into the conversation's file, or handed the query that
 * runs the conversation. The conversation is null when the recorded query names none.
 */
export interface NameNoted {
  readonly conversation: string | null;
  readonly name: string;
  readonly how: "startedWith" | "written" | "handedToQuery";
}

/** The names a playback noted, in their order, and a wait for a number of them. */
export const namesNoted = () => {
  const names: Array<NameNoted> = [];
  const waitingForNames = new Set<() => void>();
  const note = (noted: NameNoted) => {
    names.push(noted);
    for (const wake of waitingForNames) {
      wake();
    }
  };
  const namesUpTo = (count: number) =>
    Effect.callback<ReadonlyArray<NameNoted>>((resume) => {
      const wake = () => {
        if (names.length >= count) {
          waitingForNames.delete(wake);
          resume(Effect.succeed([...names]));
        }
      };
      waitingForNames.add(wake);
      wake();
      return Effect.sync(() => waitingForNames.delete(wake));
    });
  return { names, namesUpTo, note };
};
