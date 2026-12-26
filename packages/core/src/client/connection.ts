/**
 * The Client's connection to a Host: one WebSocket that carries Effect RPC, with the
 * connection's version and the Client's access on the connection and on every request.
 *
 * It runs in a browser page as in Node, through the global WebSocket, and holds no React.
 */
import { Effect, Layer, Redacted } from "effect";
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
