import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import type { UUID } from "node:crypto";

const isUuid = (id: string): id is UUID =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

const userMessageOf = (message: TurnStart["message"]): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content: message.text },
  parent_tool_use_id: null,
  ...(isUuid(message.id) ? { uuid: message.id } : null),
});

/**
 * The prompt Claude Code reads in a Turn: the Turn's message, then each message handed in while
 * the Turn runs, in their order, kept open until the Turn has ended. Each `read` of it starts
 * at the Turn's message, so that a query started again, after Claude Code refused to start the
 * first, is handed every message the first was handed, none of which Claude Code took. Each
 * message goes in under its id, which Claude Code takes only in the form of a UUID, as a Client
 * makes it (#48).
 */
export const promptOf = (first: TurnStart["message"]) => {
  const handed: Array<SDKUserMessage> = [userMessageOf(first)];
  let ended = false;
  let handedInOrEnded = Promise.withResolvers<void>();
  const wake = () => {
    const waiting = handedInOrEnded;
    handedInOrEnded = Promise.withResolvers<void>();
    waiting.resolve();
  };
  async function* read(): AsyncGenerator<SDKUserMessage> {
    let next = 0;
    for (;;) {
      const message = handed[next];
      if (message !== undefined) {
        next += 1;
        yield message;
      } else if (ended) {
        return;
      } else {
        await handedInOrEnded.promise;
      }
    }
  }
  return {
    read,
    handIn: (message: TurnStart["message"]) => {
      handed.push(userMessageOf(message));
      wake();
    },
    end: () => {
      ended = true;
      wake();
    },
  };
};
