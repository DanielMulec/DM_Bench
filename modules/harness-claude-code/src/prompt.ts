import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { MessageImage, TurnMessage } from "@dm-bench/core/host";
import { Buffer } from "node:buffer";

import { isUuid } from "./uuid.ts";

// Claude works best when images come before text
// (https://platform.claude.com/docs/en/build-with-claude/vision).
const imageBlockOf = ({ bytes, type }: MessageImage) => ({
  type: "image" as const,
  source: {
    type: "base64" as const,
    media_type: type,
    data: Buffer.from(bytes).toString("base64"),
  },
});

const contentOf = (message: TurnMessage): SDKUserMessage["message"]["content"] => {
  const { images } = message;
  if (images.length === 0) {
    return message.text;
  }
  const text = message.text.trim() === "" ? [] : [{ type: "text" as const, text: message.text }];
  return [...images.map(imageBlockOf), ...text];
};

const userMessageOf = (message: TurnMessage): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content: contentOf(message) },
  parent_tool_use_id: null,
  ...(isUuid(message.id) ? { uuid: message.id } : null),
});

/**
 * The prompt Claude Code reads along a stream, open until `end`; `wasRead` and `takeBackUnread` take
 * the place `handIn` gives. `read` starts at the Turn's message until `claudeCodeStarted`, for a query
 * started again after a refusal; then a read message is let go. An id is taken only as a UUID (#48).
 */
export const promptOf = (first: TurnMessage) => {
  const handed: Array<SDKUserMessage | undefined> = [userMessageOf(first)];
  let ended = false;
  let settled = false;
  let read = 0;
  let released = 0;
  let handedInOrEnded = Promise.withResolvers<void>();
  const wake = () => {
    const waiting = handedInOrEnded;
    handedInOrEnded = Promise.withResolvers<void>();
    waiting.resolve();
  };
  const releaseRead = () => {
    handed.fill(undefined, released, read);
    released = Math.max(released, read);
  };
  async function* reader(): AsyncGenerator<SDKUserMessage> {
    let next = 0;
    for (;;) {
      if (next < handed.length) {
        const message = handed[next];
        next += 1;
        read = Math.max(read, next);
        if (settled) {
          releaseRead();
        }
        if (message !== undefined) {
          yield message;
        }
      } else if (ended) {
        return;
      } else {
        await handedInOrEnded.promise;
      }
    }
  }
  return {
    read: reader,
    handIn: (message: TurnMessage): number => {
      handed.push(userMessageOf(message));
      wake();
      return handed.length - 1;
    },
    wasRead: (place: number): boolean => read > place,
    takeBackUnread: (place: number): void => {
      handed[place] = undefined;
    },
    claudeCodeStarted: () => {
      settled = true;
      releaseRead();
    },
    end: () => {
      ended = true;
      wake();
    },
  };
};
