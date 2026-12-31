import { connectToHost, shellChannelName } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { Effect, Redacted, Schema } from "effect";
import type { Scope } from "effect";
import type { Page } from "playwright";

import { limited } from "../launch-test/limits.ts";

const readAddress = Schema.decodeUnknownSync(
  Schema.Struct({ access: Schema.String, url: Schema.String }),
);

/** What a second Client does once it is connected. */
export type Asking<A> = (client: HostClient) => Effect.Effect<A, unknown, Scope.Scope>;

/**
 * Connects a second Client to the Host of the Window's page, as the Shell tells it the address, and
 * gives what `asking` came to, for which it has a minute.
 */
export const askHostOf = async <A>(page: Page, asking: Asking<A>): Promise<A> => {
  const address = readAddress(
    await limited(page.evaluate<unknown>(`${shellChannelName}.hostAddress()`), 10_000),
  );
  return Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        connectToHost({ url: address.url, access: Redacted.make(address.access) }),
        asking,
      ),
    ).pipe(Effect.timeout("1 minute")),
  );
};
