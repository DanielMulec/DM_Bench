import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Effect, Stream } from "effect";

import type { AgentSdk } from "../agent-sdk.ts";

/**
 * The first query's Claude Code stops by itself once `stops` is done, after its first message: as
 * a process that ends right as the next message is handed in, before reading it or, with `reads`,
 * after. Every later query is the playback's own.
 */
export const stoppingAtTheNextMessage = (
  sdk: AgentSdk,
  stops: Deferred.Deferred<void>,
  reads: boolean,
) => {
  const read = { second: false };
  let queries = 0;
  const stopping: AgentSdk = {
    ...sdk,
    query: (params) => {
      queries += 1;
      if (queries > 1) {
        return sdk.query(params);
      }
      const handed = params.prompt[Symbol.asyncIterator]();
      async function* firstOnly(): AsyncGenerator<SDKUserMessage> {
        const opening = await handed.next();
        if (opening.done !== true) {
          yield opening.value;
        }
        if (reads) {
          await handed.next();
          read.second = true;
        }
        await new Promise<never>(() => {});
      }
      return Effect.map(sdk.query({ ...params, prompt: firstOnly() }), (running) => ({
        ...running,
        messages: running.messages.pipe(Stream.interruptWhen(Deferred.await(stops))),
      }));
    },
  };
  return { sdk: stopping, read };
};
