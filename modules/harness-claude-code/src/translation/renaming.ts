import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { Option, Schema } from "effect";

import type { ResultMessage } from "./usage.ts";

// Claude Code's own rename command, under its name and its other name (`slash-commands.jsonl`, #72).
const renameCommand = /^\/(?:rename|name)(?:\s|$)/u;

// Claude Code announces the conversation's title as each of its processes starts, and again as
// `/rename` names it, which it begins with a `command_lifecycle` of the command's message; neither
// message is in the Agent SDK 0.3.357's types (`slash-rename.jsonl`, #72).
const decodeCommandBegun = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("command_lifecycle"),
    state: Schema.Literal("started"),
    command_uuid: Schema.String,
  }),
);

/** Claude Code's message that announces the conversation's title, with the title. */
export const decodeTitleAnnounced = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("system"),
    subtype: Schema.Literal("session_title_changed"),
    title: Schema.String,
  }),
);

const decodeRenameResult = Schema.decodeUnknownOption(
  Schema.Struct({
    subtype: Schema.Literal("success"),
    is_error: Schema.Literal(false),
    local_command: Schema.Literal("rename"),
  }),
);

/** What the end of a rename command's Turn comes to. */
export type RenameEnded =
  | { readonly _tag: "Named"; readonly report: HarnessReport }
  | { readonly _tag: "ReadTitle" }
  | { readonly _tag: "Nothing" };

const nothing: RenameEnded = { _tag: "Nothing" };

/**
 * The name Claude Code gives its conversation for a rename command the user sent: the title it
 * announces once the command began, the last one if it announces more, or, where it announces
 * none and its result says that the command ran, the title to be read from the conversation
 * afterwards. A title Claude Code announces at any other time, as when its process starts,
 * names nothing.
 */
export class Renaming {
  #asked: string | null = null;
  #begun = false;
  #title: string | null = null;

  /** Notes the user's message that a Turn starts with. */
  handedIn(message: { readonly id: string; readonly text: string }): void {
    this.#asked = renameCommand.test(message.text.trimStart()) ? message.id : null;
    this.#begun = false;
    this.#title = null;
  }

  /** Notes a message Claude Code delivered. */
  read(message: SDKMessage): void {
    if (this.#asked === null) {
      return;
    }
    const begun = decodeCommandBegun(message);
    if (Option.isSome(begun) && begun.value.command_uuid === this.#asked) {
      this.#begun = true;
    }
    const announced = decodeTitleAnnounced(message);
    if (this.#begun && Option.isSome(announced)) {
      this.#title = announced.value.title;
    }
  }

  /** What the result that ends the Turn comes to; the rename command is over with it. */
  ended(result: ResultMessage): RenameEnded {
    const asked = this.#asked !== null;
    const title = this.#title;
    this.#asked = null;
    this.#begun = false;
    this.#title = null;
    if (!asked) {
      return nothing;
    }
    if (title !== null) {
      return { _tag: "Named", report: { _tag: "ConversationNamed", name: title } };
    }
    return Option.isSome(decodeRenameResult(result)) ? { _tag: "ReadTitle" } : nothing;
  }
}
