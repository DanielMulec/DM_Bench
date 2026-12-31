import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { Option, Schema } from "effect";

type ChainMessage = Extract<SDKMessage, { type: "user" | "assistant" }>;

const decodeStartFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("result"),
    subtype: Schema.Literal("error_during_execution"),
    errors: Schema.Array(Schema.String),
  }),
);

/**
 * Whether the message is Claude Code's refusal to resume its conversation at `place`: an error
 * result in these words, before any `system/init`, as Claude Code 2.1.358 gave it (#52). It is
 * the one refusal DM Bench takes as proof that Claude Code took none of the Turn's messages.
 */
export const refusesPlace = (message: unknown, place: string | undefined): boolean =>
  place !== undefined &&
  Option.match(decodeStartFailure(message), {
    onNone: () => false,
    onSome: ({ errors }) =>
      errors.some((error) => error.trim() === `No message found with message.uuid of: ${place}`),
  });

/**
 * The place a later Turn can resume at, or the one before when a Turn settles none. Claude Code
 * 2.1.358 (#52) writes an assistant message to its file once whole, a user message at once, which
 * a resume there hands the Model again, and by a result every message before it.
 */
export class ResumePosition {
  #conversation: string | null = null;
  #last: { readonly uuid: string; readonly usersMessage: boolean } | null = null;

  /** Claude Code's id of the conversation, as it named it last at its start; null before. */
  get conversation(): string | null {
    return this.#conversation;
  }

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

  /** At the message a new conversation begins with, by its `uuid`: that message, in its conversation. */
  begins(uuid: string): ReadonlyArray<HarnessReport> {
    const conversationId = this.#conversation;
    return conversationId === null
      ? []
      : [{ _tag: "ResumePositionMoved", conversationId, position: uuid }];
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
