/**
 * The page's address, which names the open Session, so that a reload shows it again. It
 * names the Session together with the Host it belongs to.
 */
import { Context, Effect, Layer, Option } from "effect";

import { HostId, SessionId } from "../shapes.ts";
import type { SessionRef } from "./held.ts";

const hostParameter = "host";
const sessionParameter = "session";

/** Reads the open Session from an address's query, such as `?host=…&session=…`. */
const sessionInAddress = (search: string): Option.Option<SessionRef> => {
  const query = new URLSearchParams(search);
  const hostId = query.get(hostParameter);
  const sessionId = query.get(sessionParameter);
  return hostId === null || sessionId === null || hostId === "" || sessionId === ""
    ? Option.none()
    : Option.some({ hostId: HostId.make(hostId), sessionId: SessionId.make(sessionId) });
};

/** The query of an address that names the open Session, keeping the query's other parts. */
const addressWithSession = (search: string, open: Option.Option<SessionRef>): string => {
  const query = new URLSearchParams(search);
  query.delete(hostParameter);
  query.delete(sessionParameter);
  if (Option.isSome(open)) {
    query.set(hostParameter, open.value.hostId);
    query.set(sessionParameter, open.value.sessionId);
  }
  const text = query.toString();
  return text === "" ? "" : `?${text}`;
};

/** The query of an address that names the Session, such as `?host=…&session=…`. */
export const addressOf = (ref: SessionRef): string => addressWithSession("", Option.some(ref));

export class PageAddress extends Context.Service<
  PageAddress,
  {
    /** The Session the address names, if it names one. */
    readonly read: Effect.Effect<Option.Option<SessionRef>>;
    /** Names the open Session in the address, in place of the one it named. */
    readonly show: (open: Option.Option<SessionRef>) => Effect.Effect<void>;
  }
>()("dm-bench/core/client/PageAddress") {
  /** The address of the browser page the Client runs in. */
  static readonly browser = Layer.sync(PageAddress)(() => ({
    read: Effect.sync(() => sessionInAddress(globalThis.location.search)),
    show: (open) =>
      Effect.sync(() => {
        const { hash, pathname, search } = globalThis.location;
        const next = addressWithSession(search, open);
        if (next !== search) {
          globalThis.history.replaceState(
            globalThis.history.state,
            "",
            `${pathname}${next}${hash}`,
          );
        }
      }),
  }));
}
