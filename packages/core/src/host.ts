import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { Clock, Effect, FileSystem, Layer, Option, Redacted, Schedule, Schema } from "effect";
import type { Scope } from "effect";
import { Headers, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { Socket } from "effect/socket";
import { createHash, timingSafeEqual } from "node:crypto";
import { join } from "node:path";

import { BenchSettingsStore } from "./bench-settings.ts";
import { Database } from "./database/database.ts";
import type { Migration } from "./database/database.ts";
import { coreMigrations } from "./database/migrations.ts";
import type { AdapterHost, HarnessAdapter } from "./harness-contract.ts";
import { makeHostHttpServer } from "./host-http-server.ts";
import { HostIdentity } from "./host-identity.ts";
import { hostHandlers, serveRequests } from "./host-requests.ts";
import { answerImages, isImagesPath, pathAsWritten } from "./images-http.ts";
import { startShellEnvironment } from "./login-shell.ts";
import type { LoginShell, ShellEnvironment } from "./login-shell.ts";
import { runsElectronAsNode, startEnvironmentOf } from "./login-shell/start-environment.ts";
import { OwedWork } from "./owed-work.ts";
import type { OwedWorkKind } from "./owed-work/kinds.ts";
import { Projects } from "./projects.ts";
import { Receipts } from "./receipts.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { Sending } from "./sending.ts";
import { continuationPieces, oweContinuationOf } from "./sending/continuation-pieces.ts";
import { oweSecondSnapshotsOf } from "./sending/second-snapshots.ts";
import { SessionRecords } from "./session-records.ts";
import { Settings } from "./settings.ts";
import { Snapshots } from "./snapshots.ts";
import { StoredImages } from "./stored-images.ts";
import {
  Access,
  AccessRefused,
  accessHeader,
  accessProtocolPrefix,
  connectionPath,
  connectionVersion,
  versionMismatchCloseCode,
  versionProtocol,
} from "./shapes.ts";

export { coreMigrations } from "./database/migrations.ts";
export { titleInstruction } from "./titles.ts";
export { nameLimit } from "./conversation-names.ts";
export { usersLoginShell } from "./login-shell.ts";
export type { LoginShell } from "./login-shell.ts";
export { owedWorkKind } from "./owed-work/kinds.ts";
export type { OwedWorkKind } from "./owed-work/kinds.ts";
export type * from "./harness-contract.ts";

export interface HostModule {
  readonly id: string;
  /** Fills the Slot for a Harness Adapter, unless a Module before it in the list does. */
  readonly harnessAdapter?: (host: AdapterHost) => HarnessAdapter;
  /** The kinds of work it adds to what the Host can owe, each with its rule for a crash. */
  readonly owedWork?: ReadonlyArray<OwedWorkKind>;
}

const adapterHostOf = (
  environment: ShellEnvironment | undefined,
  settings: BenchSettingsStore["Service"],
): AdapterHost => ({
  environmentMark: environment?.environmentMark ?? (() => ({ capturesBegun: 0 })),
  refreshEnvironment: environment?.refreshEnvironment ?? (() => Effect.void),
  startEnvironment: (names) =>
    Effect.gen(function* () {
      const answer = yield* environment?.lastAnswer ?? Effect.undefined;
      const { loginShellEnvironment } = yield* settings.current;
      return startEnvironmentOf(process.env, loginShellEnvironment ? answer : undefined, names);
    }),
});

const harnessSlotOf = (
  modules: ReadonlyArray<HostModule>,
  environment: ShellEnvironment | undefined,
  settings: BenchSettingsStore["Service"],
): Effect.Effect<HarnessSlot["Service"]> => {
  const filling = modules.flatMap(({ harnessAdapter, id }) =>
    harnessAdapter === undefined ? [] : [{ id, harnessAdapter }],
  )[0];
  if (filling === undefined) {
    return Effect.succeedNone;
  }
  return Effect.try(() => filling.harnessAdapter(adapterHostOf(environment, settings))).pipe(
    Effect.map((adapter) =>
      Option.some({
        id: filling.id,
        adapter,
        readyWait: environment?.readyWait ?? (() => null),
      }),
    ),
    Effect.catch((error) =>
      Effect.as(
        Effect.logError(
          "The Module's Harness Adapter failed as it was made; the Slot stays empty.",
          {
            module: filling.id,
            reason: error.message,
          },
        ),
        Option.none(),
      ),
    ),
  );
};

export interface HostOptions {
  readonly dataFolder: string;
  /** The port on the loopback address; 0 lets the system pick a free one. */
  readonly port: number;
  /** The Window's access, which the Shell made. */
  readonly access: Redacted.Redacted<string>;
  readonly modules: ReadonlyArray<HostModule>;
  /** The numbered list that tells the data's format; a newer DM Bench has a longer one. */
  readonly migrations?: ReadonlyArray<Migration>;
  /**
   * The shell the Host asks for its environment in the background as it starts, which a
   * Harness waits for before its first start; none starts each Harness at once.
   */
  readonly loginShell?: LoginShell;
}

export interface RunningHost {
  readonly url: string;
  readonly port: number;
}

export class HostStartRefused extends Schema.TaggedError<
  HostStartRefused,
  { readonly brand: unique symbol }
>()("HostStartRefused", {
  message: Schema.String,
}) {}

const unnamedFilesRemovedEvery = "1 day";

// The Host is reachable from its own machine only (ADR 0014).
const loopback = "127.0.0.1";

export const databaseFileName = "dm-bench.sqlite";

// A WebSocket subprotocol allows these characters: https://www.rfc-editor.org/rfc/rfc6455#section-4.1
const accessPattern = /^[\w-]+$/u;

const digest = (value: string) => createHash("sha256").update(value).digest();

const makeAccessCheck = (access: Redacted.Redacted<string>) => {
  const expectedDigest = digest(Redacted.value(access));
  return (presented: string | undefined): boolean =>
    presented !== undefined && timingSafeEqual(digest(presented), expectedDigest);
};

const offeredProtocols = (header: string | undefined): ReadonlyArray<string> =>
  (header ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter((protocol) => protocol.length > 0);

const offeredAccess = (protocols: ReadonlyArray<string>): string | undefined =>
  protocols
    .find((protocol) => protocol.startsWith(accessProtocolPrefix))
    ?.slice(accessProtocolPrefix.length);

const isVersionProtocol = (protocol: string): boolean => /^dm-bench\.\d+$/u.test(protocol);

// A client fails a connection whose answer names a subprotocol the client did not offer
// (https://www.rfc-editor.org/rfc/rfc6455#section-4.1).
const chooseProtocol = (protocols: Set<string>): string | false =>
  protocols.has(versionProtocol(connectionVersion))
    ? versionProtocol(connectionVersion)
    : ([...protocols].find(isVersionProtocol) ?? false);

const refuseVersion = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  offered: string,
) {
  const socket = yield* request.upgrade;
  // Effect's socket makes the connection when its reader is taken, and only then sends (#36).
  yield* socket.reader;
  const writer = yield* socket.writer;
  yield* writer.write(
    new Socket.CloseEvent(
      versionMismatchCloseCode,
      `This Host speaks connection version ${connectionVersion} and the Client offered ${offered}.`,
    ),
  );
  return HttpServerResponse.empty();
});

const serveConnection = Effect.fnUntraced(function* (
  accessFits: (presented: string | undefined) => boolean,
) {
  const { httpEffect, protocol } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
  yield* serveRequests.pipe(Effect.provideService(RpcServer.Protocol, protocol), Effect.forkScoped);

  const images = yield* StoredImages;
  const connectionApp = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const written = pathAsWritten(request);
    if (isImagesPath(written)) {
      return yield* answerImages(request, written, accessFits, images);
    }
    const { pathname } = new URL(request.url, "http://host");
    if (pathname !== connectionPath) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const protocols = offeredProtocols(request.headers["sec-websocket-protocol"]);
    if (!accessFits(offeredAccess(protocols))) {
      return HttpServerResponse.text("The connection has no valid access.", { status: 401 });
    }
    if (!protocols.includes(versionProtocol(connectionVersion))) {
      const offered = protocols.filter(isVersionProtocol);
      return yield* refuseVersion(request, offered.length > 0 ? offered.join(", ") : "no version");
    }
    return yield* httpEffect;
  }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 })),
    Effect.interruptible,
  );
  return { connectionApp };
});

/**
 * Starts the Host: one WebSocket carrying Effect RPC (ADR 0008), and images over HTTP on its port.
 * Before a Client can connect, it sorts out what the last run left (`SessionRecords.closeLeftOpen`),
 * takes up the list of owed work, and removes old stored files no saved message names, then daily.
 */
export const startHost = Effect.fn("startHost")(function* (
  options: HostOptions,
): Effect.fn.Return<RunningHost, HostStartRefused, Scope.Scope | FileSystem.FileSystem> {
  const startedAt = yield* Clock.currentTimeMillis;
  delete process.env[runsElectronAsNode];
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(options.dataFolder, { recursive: true, mode: 0o700 }).pipe(
    Effect.mapError(
      (cause) =>
        new HostStartRefused({
          message: `The Data Folder ${options.dataFolder} could not be made: ${cause.message}`,
        }),
    ),
  );

  if (!accessPattern.test(Redacted.value(options.access))) {
    return yield* new HostStartRefused({
      message: "The Window's access has to be base64url text: letters, digits, - and _.",
    });
  }
  const accessFits = makeAccessCheck(options.access);
  const environment =
    options.loginShell === undefined ? undefined : yield* startShellEnvironment(options.loginShell);
  const slot = Layer.effect(
    HarnessSlot,
    Effect.flatMap(BenchSettingsStore, (settings) =>
      harnessSlotOf(options.modules, environment, settings),
    ),
  );
  const database = Database.layer(
    join(options.dataFolder, databaseFileName),
    options.migrations ?? coreMigrations,
  );
  const accessCheck = Layer.succeed(Access)((effect, { headers }) =>
    accessFits(Option.getOrUndefined(Headers.get(headers, accessHeader)))
      ? effect
      : Effect.fail(new AccessRefused({ message: "The request has no valid access." })),
  );
  const services = yield* Layer.build(
    Layer.mergeAll(hostHandlers, accessCheck, RpcSerialization.layerJson).pipe(
      Layer.provideMerge(Sending.layer),
      Layer.provide(HostIdentity.layer),
      Layer.provideMerge(Snapshots.layer(options.dataFolder)),
      Layer.provideMerge(StoredImages.layer(options.dataFolder)),
      Layer.provideMerge(Settings.layer),
      Layer.provideMerge(SessionRecords.layer),
      Layer.provideMerge(
        OwedWork.layer(
          options.modules.flatMap(({ owedWork = [] }) => owedWork),
          startedAt,
        ),
      ),
      Layer.provideMerge(Projects.layer),
      Layer.provideMerge(Receipts.layer),
      Layer.provideMerge(slot),
      Layer.provideMerge(BenchSettingsStore.layer),
      Layer.provide(database),
    ),
  ).pipe(Effect.mapError((cause) => new HostStartRefused({ message: cause.message })));

  yield* Effect.gen(function* () {
    const [records, owedWork] = yield* Effect.all([SessionRecords, OwedWork]);
    yield* records.closeLeftOpen({
      secondSnapshots: oweSecondSnapshotsOf(owedWork),
      sessionsToGoOn: owedWork.sessionsOwed(continuationPieces.name),
      continuation: oweContinuationOf(owedWork),
    });
    yield* owedWork.takeUp;
  }).pipe(Effect.provideContext(services));
  const removeOldUnnamed = Effect.flatMap(StoredImages, (images) => images.removeOldUnnamed).pipe(
    Effect.provideContext(services),
  );
  yield* removeOldUnnamed;
  yield* Effect.schedule(
    Effect.forkChild(removeOldUnnamed),
    Schedule.fixed(unnamedFilesRemovedEvery),
  ).pipe(Effect.forkScoped);

  const { connectionApp } = yield* serveConnection(accessFits).pipe(
    Effect.provideContext(services),
  );
  const server = yield* NodeHttpServer.make(makeHostHttpServer, {
    host: loopback,
    port: options.port,
    /* Without client tracking, closing the WebSocket server does not wait for the
       connections that the server's own shutdown closes after it (#36). */
    websocket: { handleProtocols: chooseProtocol, clientTracking: false },
  }).pipe(
    Effect.mapError(
      (cause) =>
        new HostStartRefused({
          message: `The Host could not listen on port ${options.port}: ${cause.message}`,
        }),
    ),
  );
  yield* server.serve(connectionApp);

  const address = server.address;
  const port = address._tag === "UnixPathAddress" ? options.port : address.port;
  return { url: `ws://${loopback}:${port}${connectionPath}`, port };
}, Effect.provide(NodeFileSystem.layer));
