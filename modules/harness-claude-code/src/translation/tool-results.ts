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
}

/** The tool results a user message carries back to Claude Code. */
export const toolResultsOf = (message: UserMessage): ReadonlyArray<ToolResult> => {
  const { content } = message.message;
  return typeof content === "string"
    ? []
    : content.flatMap((block) =>
        block.type === "tool_result"
          ? [
              {
                toolUseId: block.tool_use_id,
                content: block.content,
                failed: block.is_error === true,
              },
            ]
          : [],
      );
};
