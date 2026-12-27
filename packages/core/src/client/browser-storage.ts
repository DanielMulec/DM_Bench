/**
 * What the Window keeps in its browser storage: which Session is open, filed under the Host
 * it belongs to (ADR 0018), so that a fresh start shows it again. It keeps the Session's id
 * only; the Session itself is always loaded from the Host.
 */
import { Context, Effect, Layer, Option, Schema } from "effect";

import { SessionId } from "../shapes.ts";
import type { HostId } from "../shapes.ts";
import type { SessionRef } from "./held.ts";

/** The entry of one Host, apart from every other Host's, so that none replaces another. */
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
  /** The local storage of the browser page the Client runs in. */
  static readonly browser = Layer.sync(BrowserStorage)(() => ({
    // The storage is input from outside the process: what it holds is checked as it is read.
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
