import { Context, Effect, Layer, Option, Schema } from "effect";

import { SessionId } from "../shapes.ts";
import type { HostId } from "../shapes.ts";
import type { SessionRef } from "./held.ts";

const entryOf = (hostId: HostId): string => `dm-bench/open-session/${hostId}`;

const readSessionId = Schema.decodeUnknownOption(SessionId);

export class BrowserStorage extends Context.Service<
  BrowserStorage,
  {
    /**
     * The Session that was last open with this Host, if the storage names one. Storage that
     * cannot be read names none.
     */
    readonly openSession: (hostId: HostId) => Effect.Effect<Option.Option<SessionRef>>;
    /**
     * Keeps the Session as the one open with its Host, in place of the one kept before. A
     * storage that cannot be written keeps nothing, and the Window goes on without it.
     */
    readonly keepOpen: (ref: SessionRef) => Effect.Effect<void>;
  }
>()("dm-bench/core/client/BrowserStorage") {
  static readonly browser = Layer.sync(BrowserStorage)(() => ({
    openSession: (hostId) =>
      Effect.try(() => globalThis.localStorage.getItem(entryOf(hostId))).pipe(
        Effect.map((stored) =>
          readSessionId(stored).pipe(
            Option.filter((sessionId) => sessionId !== ""),
            Option.map((sessionId) => ({ hostId, sessionId })),
          ),
        ),
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("The Window's browser storage could not be read", error),
            Option.none(),
          ),
        ),
      ),
    keepOpen: (ref) =>
      Effect.try(() => globalThis.localStorage.setItem(entryOf(ref.hostId), ref.sessionId)).pipe(
        Effect.ignore({
          log: "Warn",
          message: "The Window's browser storage could not be written",
        }),
      ),
  }));
}
