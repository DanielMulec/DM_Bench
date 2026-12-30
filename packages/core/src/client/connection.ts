import { Context, Duration, Effect, Layer, Redacted, Schedule, SubscriptionRef } from "effect";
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
  readonly access: Redacted.Redacted<string>;
}

/**
 * What a request runs once it is put on an open connection. It is not run for one that failed
 * before, or that was handed to a WebSocket already closing, which drops it.
 */
export const WentOut = Context.Reference<() => void>("dm-bench/core/client/WentOut", {
  defaultValue: () => () => undefined,
});

const webSocketOpen = 1;

const tellingWhatWentOut = (socketOpen: () => boolean) =>
  Layer.effect(RpcClient.Protocol)(
    Effect.map(RpcClient.Protocol, (protocol) => ({
      ...protocol,
      send: (clientId, request, transferables) => {
        const sending = protocol.send(clientId, request, transferables);
        return request._tag === "Request"
          ? Effect.flatMap(WentOut, (wentOut) =>
              Effect.tap(sending, () => Effect.sync(() => (socketOpen() ? wentOut() : undefined))),
            )
          : sending;
      },
    })),
  );

/**
 * Connects to a Host over one WebSocket that carries Effect RPC (ADR 0008), in a browser page
 * as in Node, and tells whether that is open. The connection closes with the scope.
 */
export const linkToHost = Effect.fnUntraced(function* (address: HostAddress) {
  const access = Redacted.value(address.access);
  const connectionOpen = yield* SubscriptionRef.make(false);
  let newest: Socket.WebSocketLike | undefined;
  const constructor = Layer.effect(Socket.WebSocketConstructor)(
    Effect.map(Socket.WebSocketConstructor, (make) => (url, options) => {
      newest = make(url, options);
      return newest;
    }),
  ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
  const connection = Layer.mergeAll(
    tellingWhatWentOut(() => newest?.readyState === webSocketOpen).pipe(
      Layer.provide(RpcClient.layerProtocolSocket()),
      Layer.provide(
        Layer.succeed(RpcClient.ConnectionHooks)({
          onConnect: SubscriptionRef.set(connectionOpen, true),
          onDisconnect: SubscriptionRef.set(connectionOpen, false),
        }),
      ),
      Layer.provide(
        Socket.layerWebSocket(address.url, {
          protocols: [versionProtocol(connectionVersion), `${accessProtocolPrefix}${access}`],
        }),
      ),
      Layer.provide(constructor),
      Layer.provide(RpcSerialization.layerJson),
    ),
    RpcMiddleware.layerClient(Access, ({ request, next }) =>
      next({ ...request, headers: Headers.set(request.headers, accessHeader, access) }),
    ),
  );
  const services = yield* Layer.build(connection);
  const client = yield* RpcClient.make(HostRpcs).pipe(Effect.provideContext(services));
  return { client, connectionOpen };
});

/** A Client's connection to a Host, and whether it is open now. */
export type HostLink = Effect.Success<ReturnType<typeof linkToHost>>;

export const connectToHost = (address: HostAddress) =>
  Effect.map(linkToHost(address), ({ client }) => client);

export type HostClient = HostLink["client"];

const resubscribeInterval = Duration.millis(250);

export const isConnectionLost = (error: unknown): boolean =>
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
 * soon as it is back: the Host could not be reached, or the connection was lost. Any other
 * failure ends it, also a defect of the protocol, such as an answer that cannot be read.
 */
export const whileConnectionLost = Schedule.spaced(resubscribeInterval).pipe(
  Schedule.while(({ input }: { readonly input: unknown }) => isConnectionLost(input)),
);
