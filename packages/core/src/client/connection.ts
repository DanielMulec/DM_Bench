/**
 * The Client's connection to a Host: one WebSocket that carries Effect RPC, with the
 * connection's version and the Client's access on the connection and on every request.
 *
 * It runs in a browser page as in Node, through the global WebSocket, and holds no React.
 */
import { Duration, Effect, Layer, Redacted, Schedule } from "effect";
import { Headers } from "effect/http";
import { RpcClient, RpcMiddleware, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import {
  Access,
  accessHeader,
  accessProtocolPrefix,
  connectionVersion,
  HostRpcs,
  versionProtocol,
} from "../shapes.ts";

export interface HostAddress {
  /** The address the Host gave out, such as `ws://127.0.0.1:4100/connection`. */
  readonly url: string;
  /** The Client's access to that Host. */
  readonly access: Redacted.Redacted<string>;
}

/** Connects to a Host. The connection closes with the scope. */
export const connectToHost = Effect.fnUntraced(function* (address: HostAddress) {
  const access = Redacted.value(address.access);
  const connection = Layer.mergeAll(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(address.url, {
          protocols: [versionProtocol(connectionVersion), `${accessProtocolPrefix}${access}`],
        }),
      ),
      Layer.provide(Socket.layerWebSocketConstructorGlobal),
      Layer.provide(RpcSerialization.layerJson),
    ),
    RpcMiddleware.layerClient(Access, ({ request, next }) =>
      next({ ...request, headers: Headers.set(request.headers, accessHeader, access) }),
    ),
  );
  const services = yield* Layer.build(connection);
  return yield* RpcClient.make(HostRpcs).pipe(Effect.provideContext(services));
});

export type HostClient = Effect.Success<ReturnType<typeof connectToHost>>;

/** How often a Client subscribes again while its connection is lost. */
const resubscribeInterval = Duration.millis(250);

// The connection's own failure: the Host could not be reached, or the connection was lost.
// A defect of the protocol, such as an answer that cannot be read, is no such failure.
const isConnectionLost = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "RpcClientError" &&
  "reason" in error &&
  typeof error.reason === "object" &&
  error.reason !== null &&
  "_tag" in error.reason &&
  typeof error.reason._tag === "string" &&
  error.reason._tag.startsWith("Socket");

/**
 * The schedule on which a subscription is made again after the connection was lost, as
 * soon as it is back; any other failure ends it.
 */
export const whileConnectionLost = Schedule.spaced(resubscribeInterval).pipe(
  Schedule.while(({ input }: { readonly input: unknown }) => isConnectionLost(input)),
);
