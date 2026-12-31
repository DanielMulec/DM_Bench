import { readRecording, replayRecording } from "../recordings.ts";
import { recordedOf } from "../replay/recorded.ts";
import type { Played } from "../replay/recorded.ts";

export const secondTurn = "second-turn";
const questionAnswered = "question-answered";

export type AskingTurn = "first" | "second";

/** The lines in which Claude Code asked its three questions, and which the test's stand-in never answers. */
export const askingLines = (
  t: number,
  { agentID, conversation, parent }: { agentID?: string; conversation: string; parent?: string },
): ReadonlyArray<Played> =>
  recordedOf(readRecording(questionAnswered)).queries.flatMap(({ entries }) =>
    entries.flatMap((entry): ReadonlyArray<Played> => {
      if ("ask" in entry) {
        return [
          {
            t,
            ask: { ...entry.ask, ...(agentID === undefined ? null : { agentID }) },
            answer: null,
          },
        ];
      }
      return "out" in entry &&
        entry.out.type === "assistant" &&
        entry.out.message.content.some((block) => block.type === "tool_use")
        ? [
            {
              t,
              out: { ...entry.out, session_id: conversation, parent_tool_use_id: parent ?? null },
            },
          ]
        : [];
    }),
  );

const isOfTheMessageShown = (line: Played) => "out" in line && line.out.type === "user";

/**
 * Claude Code that takes the messages of `second-turn` and asks its three questions in that Turn of the
 * two, where it waits.
 */
export const askingIn = (turn: AskingTurn) =>
  replayRecording(secondTurn, {
    edit: (lines, query) => {
      if (query !== (turn === "first" ? 0 : 1)) {
        return lines;
      }
      const begun = lines.slice(0, lines.findIndex(isOfTheMessageShown) + 1);
      const last = begun.at(-1);
      if (last === undefined || !("out" in last)) {
        throw new Error(`The ${turn} query of ${secondTurn} shows no message.`);
      }
      return [...begun, ...askingLines(last.t, { conversation: last.out.session_id ?? "" })];
    },
  });
