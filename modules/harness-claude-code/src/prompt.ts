import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { MessageImage, TurnMessage } from "@dm-bench/core/host";
import { Buffer } from "node:buffer";

import { isUuid } from "./uuid.ts";

/** A message handed to Claude Code: a Turn's, or one sent into a running Turn, which has no images. */
type HandedMessage = Pick<TurnMessage, "id" | "text"> & Partial<Pick<TurnMessage, "images">>;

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

const contentOf = (message: HandedMessage): SDKUserMessage["message"]["content"] => {
  const images = message.images ?? [];
  if (images.length === 0) {
    return message.text;
  }
  const text = message.text.trim() === "" ? [] : [{ type: "text" as const, text: message.text }];
  return [...images.map(imageBlockOf), ...text];
};

const userMessageOf = (message: HandedMessage): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content: contentOf(message) },
  parent_tool_use_id: null,
  ...(isUuid(message.id) ? { uuid: message.id } : null),
});

/**
 * The prompt Claude Code reads in a Turn: the Turn's message, then each message handed in while
 * the Turn runs, in their order, kept open until the Turn has ended. A message with images goes
 * in as an image block for each, its bytes as they are, then its text where it has any. Until
 * `claudeCodeStarted`, each `read` of it starts at the Turn's message, so that a query started again,
 * after Claude Code refused to start the first, is handed every message the first was handed,
 * none of which Claude Code took; once Claude Code has started, it keeps no message it handed
 * over, and so no image's bytes. Each message goes in under its id, which Claude Code takes only
 * in the form of a UUID, as a Client makes it (#48).
 */
export const promptOf = (first: HandedMessage) => {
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
    handIn: (message: HandedMessage) => {
      handed.push(userMessageOf(message));
      wake();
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
