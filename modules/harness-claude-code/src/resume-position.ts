/**
 * Where a later Turn goes on in Claude Code's conversation: only at a place Claude Code has
 * settled in the conversation's own file. Measured against Claude Code 2.1.358 on 27 December
 * 2026:
 *
 * - Claude Code writes an assistant message to that file only once the Model's whole message
 *   has arrived. A message it delivered while the answer still streamed, such as a finished
 *   block of thinking, is missing from the file when its process ends before then, and a later
 *   resume at it is refused with "No message found with message.uuid of: …".
 * - It writes the user's message at once. A Turn cut before Claude Code answered leaves that
 *   message unanswered at the end of the file, and a resume there hands it to the Model again
 *   together with the next message, which then redoes the cut work.
 * - By the time it gives a result, it has written every message it delivered before it.
 *
 * So a place settles only at a result: the last message of the main conversation Claude Code
 * delivered before it, unless that is a user's message Claude Code did not answer, as at a
 * failure before any answer. After the user's stop, Claude Code notes in the conversation that
 * the user interrupted it before its result, and that note settles. A Turn that settles no
 * place leaves the place before it, so that what the Turn did stays behind in Claude Code's
 * conversation and nothing of it is done again. The place is reported with its conversation,
 * so that a Session whose first Turn settled none starts a new conversation.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { Option, Schema } from "effect";

type ChainMessage = Extract<SDKMessage, { type: "user" | "assistant" }>;

// What a refusal is read by, checked where it enters: an error result with Claude Code's words.
const decodeStartFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("result"),
    subtype: Schema.Literal("error_during_execution"),
    errors: Schema.Array(Schema.String),
  }),
);

/**
 * Whether the message is Claude Code's refusal to resume its conversation at `place`, which it
 * gives as an error result in these words, naming that place, before it starts the session
 * and takes any message (measured, with no `system/init` before it). Only these words prove
 * that Claude Code took none of the Turn's messages; any other failure is no refusal.
 */
export const refusesPlace = (message: unknown, place: string | undefined): boolean =>
  place !== undefined &&
  Option.match(decodeStartFailure(message), {
    onNone: () => false,
    onSome: ({ errors }) =>
      errors.some((error) => error.trim() === `No message found with message.uuid of: ${place}`),
  });

/** The place a later Turn of the conversation can resume at, as one Turn settles it. */
export class ResumePosition {
  #conversation: string | null = null;
  // The last message of the main conversation that Claude Code keeps, and whether it is a
  // user's message, which Claude Code sends back under the id it was handed in under.
  #last: { readonly uuid: string; readonly usersMessage: boolean } | null = null;

  /** Notes the conversation Claude Code names at its start. */
  named(conversationId: string): void {
    if (conversationId !== this.#conversation) {
      this.#last = null;
    }
    this.#conversation = conversationId;
  }

  /**
   * Notes a message Claude Code delivered. A message of a subagent, and one Claude Code made up
   * for an error, is no place in the conversation.
   */
  seen(message: ChainMessage): void {
    if (
      message.parent_tool_use_id !== null ||
      message.uuid === undefined ||
      ("error" in message && message.error !== undefined)
    ) {
      return;
    }
    this.#last = {
      uuid: message.uuid,
      usersMessage: message.type === "user" && "isReplay" in message && message.isReplay === true,
    };
  }

  /**
   * At a result: the place that settled, in its conversation, or nothing. `completed` tells
   * whether the result completed Claude Code's work, which answers every message before it.
   */
  settled(completed: boolean): ReadonlyArray<HarnessReport> {
    const conversationId = this.#conversation;
    const last = this.#last;
    if (conversationId === null || last === null || (last.usersMessage && !completed)) {
      return [];
    }
    return [{ _tag: "ResumePositionMoved", conversationId, position: last.uuid }];
  }
}
