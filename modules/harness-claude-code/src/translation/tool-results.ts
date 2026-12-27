import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export type UserMessage = Extract<SDKMessage, { type: "user" }>;

const textOfResultBlock = (block: unknown): ReadonlyArray<string> => {
  if (typeof block !== "object" || block === null) {
    return [];
  }
  if ("text" in block && typeof block.text === "string") {
    return [block.text];
  }
  const loadedToolName =
    "tool_name" in block && typeof block.tool_name === "string" ? [block.tool_name] : [];
  return loadedToolName;
};

/** The text of a tool's result, as Claude Code hands it back: a text or a list of blocks. */
export const resultText = (content: unknown): string => {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content)
    ? (content as ReadonlyArray<unknown>).flatMap(textOfResultBlock).join("\n")
    : "";
};

export interface ToolResult {
  readonly toolUseId: string;
  readonly content: unknown;
  readonly failed: boolean;
  /** The tool's structured output, where Claude Code gave it, as a todo tool's carries its id. */
  readonly output: unknown;
}

/**
 * The tool results Claude Code delivers in a user message. Claude Code gives a tool's
 * structured output on the user message that carries its result, in `tool_use_result` (#63),
 * so it is read
 * only where the message carries one result.
 */
export const toolResultsOf = (message: UserMessage): ReadonlyArray<ToolResult> => {
  const { content } = message.message;
  if (typeof content === "string") {
    return [];
  }
  const results = content.flatMap((block) => (block.type === "tool_result" ? [block] : []));
  return results.map((block) => ({
    toolUseId: block.tool_use_id,
    content: block.content,
    failed: block.is_error === true,
    output: results.length === 1 ? message.tool_use_result : undefined,
  }));
};
