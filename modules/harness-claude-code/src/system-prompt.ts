import type { Options } from "@anthropic-ai/claude-agent-sdk";

export const systemPromptAppending = (texts: ReadonlyArray<string>) =>
  ({
    type: "preset",
    preset: "claude_code",
    ...(texts.length === 0 ? null : { append: texts.join("\n\n") }),
  }) satisfies Options["systemPrompt"];

// Claude Code takes it at a conversation's first request and at the first after a compaction, and
// otherwise keeps the prompt it has (ADR 0035).
export const systemPrompt = systemPromptAppending([]);
