import {
  Context,
  Duration,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schedule,
  SubscriptionRef,
} from "effect";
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

interface Asker {
  /**
   * Run as the request is put on an open connection: not for one that failed before, nor for one
   * handed to a WebSocket already closing, which drops it.
   */
  readonly wentOut: () => void;
  /** Whether the Host is told to stop once the asker no longer waits for the answer. */
  readonly callsBack: boolean;
}

/** Who asks a request, as the connection is told of it. */
export const Asker = Context.Reference<Asker>("dm-bench/core/client/Asker", {
  defaultValue: () => ({ wentOut: () => undefined, callsBack: true }),
});

interface Writing {
  /** Dropped only at the WebSocket, so that Effect's client has let go of the request by then. */
  readonly dropped: boolean;
  readonly wentOut: () => void;
}

const Writing = Context.Reference<Writing>("dm-bench/core/client/Writing", {
  defaultValue: () => ({ dropped: false, wentOut: () => undefined }),
});

const webSocketOpen = 1;

const heedingWriting = (socket: Socket.WebSocketLike): Socket.WebSocketLike => {
  const send = socket.send.bind(socket);
  return Object.assign(socket, {
    send: (data: Parameters<typeof send>[0]) => {
      const writing = Fiber.getCurrent()?.getRef(Writing);
      if (writing?.dropped === true) {
        return;
      }
      const isOpen = socket.readyState === webSocketOpen;
      send(data);
      if (isOpen) {
        writing?.wentOut();
      }
    },
  });
};

const heedingAskers = Layer.effect(RpcClient.Protocol)(
  Effect.map(RpcClient.Protocol, (protocol) => ({
    ...protocol,
    send: (clientId, message, transferables) =>
      Effect.flatMap(Asker, ({ callsBack, wentOut }) =>
        Effect.provideService(protocol.send(clientId, message, transferables), Writing, {
          dropped: message._tag === "Interrupt" && !callsBack,
          wentOut: message._tag === "Request" ? wentOut : () => undefined,
        }),
      ),
  })),
);

/**
 * Connects to a Host over one WebSocket that carries Effect RPC (ADR 0008), in a browser page
 * as in Node, and tells whether that is open. The connection closes with the scope.
 */
export const linkToHost = Effect.fnUntraced(function* (address: HostAddress) {
  const access = Redacted.value(address.access);
  const connectionOpen = yield* SubscriptionRef.make(false);
  const constructor = Layer.effect(Socket.WebSocketConstructor)(
    Effect.map(
      Socket.WebSocketConstructor,
      (make) => (url, options) => heedingWriting(make(url, options)),
    ),
  ).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
  const connection = Layer.mergeAll(
    heedingAskers.pipe(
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
