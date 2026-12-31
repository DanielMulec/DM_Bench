import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Effect,
  Equal,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Headers } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcMiddleware, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { SqlClient } from "effect/sql";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { heldSessionOf } from "./client/held.ts";
import { markOf } from "./client/marks.ts";
import { coreMigrations, databaseFileName, startHost } from "./host.ts";
import type { HostOptions, RunningHost } from "./host.ts";
import {
  Access,
  Allow,
  BenchSettings,
  accessHeader,
  accessProtocolPrefix,
  connectionVersion,
  HarnessDeclarations,
  HarnessRequest,
  HostId,
  HostRpcs,
  imagesPath,
  OtherKind,
  Permission,
  Project,
  ProjectAdded,
  ProjectChanged,
  ProjectId,
  ProjectWithSessions,
  SessionId,
  SessionItemId,
  SessionRow,
  SessionGone,
  SessionRowChanged,
  SessionSettings,
  SessionStarted,
  SettingsOfSession,
  versionProtocol,
  WholeList,
} from "./shapes.ts";
import type { IdleTime, ListUpdate } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-host-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, options: Partial<HostOptions> = {}) =>
  startHost({ dataFolder, port: 0, access, modules: [], ...options });

const projectSavedBy = (dataFolder: string, migrations: number, folder: string) =>
  Effect.gen(function* () {
    yield* Effect.scoped(hostOn(dataFolder, { migrations: coreMigrations.slice(0, migrations) }));
    const id = ProjectId.make(randomUUID());
    const db = new DatabaseSync(join(dataFolder, databaseFileName));
    db.prepare("INSERT INTO projects (id, folder) VALUES (?, ?)").run(id, folder);
    db.close();
    return { id };
  });

// The connection's pings and its time limits run on real time, as they do in the Window, so
// that moving the test clock on does not time the connection out.
const asClient = <A, E>(host: RunningHost, use: (client: HostClient) => Effect.Effect<A, E>) =>
  Effect.scoped(Effect.flatMap(TestClock.withLive(connectToHost({ url: host.url, access })), use));

/** The layers of a Client of the Host's connection that sends `requestAccess` with each request. */
const clientLayers = (
  host: RunningHost,
  requestAccess: string,
  versions: ReadonlyArray<string> = [versionProtocol(connectionVersion)],
) =>
  Layer.build(
    Layer.mergeAll(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Socket.layerWebSocket(host.url, {
            protocols: [...versions, `${accessProtocolPrefix}${Redacted.value(access)}`],
          }),
        ),
        Layer.provide(Socket.layerWebSocketConstructorGlobal),
        Layer.provide(RpcSerialization.layerJson),
      ),
      RpcMiddleware.layerClient(Access, ({ request, next }) =>
        next({ ...request, headers: Headers.set(request.headers, accessHeader, requestAccess) }),
      ),
    ),
  );

const clientSendingAccess = (
  host: RunningHost,
  requestAccess: string,
  versions: ReadonlyArray<string> = [versionProtocol(connectionVersion)],
) =>
  Effect.flatMap(clientLayers(host, requestAccess, versions), (services) =>
    RpcClient.make(HostRpcs).pipe(Effect.provideContext(services)),
  );

const anyWords = Schema.optionalKey(Schema.String);

const queueRequestIn = <const Name extends string>(name: Name) =>
  Rpc.make(name, {
    payload: {
      requestId: Schema.String,
      sessionId: Schema.String,
      messageId: Schema.String,
      text: anyWords,
      images: Schema.optionalKey(Schema.Array(Schema.String)),
      move: anyWords,
    },
    success: Schema.String,
  });

/** The requests on a Queued Message as a Client may send them that checks none of their ids. */
const UncheckedQueueRpcs = RpcGroup.make(
  queueRequestIn("SendQueuedNow"),
  queueRequestIn("EditQueuedMessage"),
  queueRequestIn("RemoveQueuedMessage"),
  queueRequestIn("MoveQueuedMessage"),
).middleware(Access);

const closeOfBareSocket = (url: string, protocols: Array<string>) =>
  Effect.callback<{ readonly code: number; readonly reason: string }>((resume) => {
    const socket = new WebSocket(url, protocols);
    socket.addEventListener("close", (event) =>
      resume(Effect.succeed({ code: event.code, reason: event.reason })),
    );
    return Effect.sync(() => socket.close());
  });

const tcpConnects = (address: string, port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host: address, port });
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => resume(Effect.succeed(false)));
    return Effect.sync(() => socket.destroy());
  });

const silentConnection = Effect.fnUntraced(function* (port: number) {
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => connect({ host: "127.0.0.1", port })),
    (opened) => Effect.sync(() => opened.destroy()),
  );
  let received = "";
  socket.on("data", (chunk: Buffer) => {
    received += chunk.toString("latin1");
  });
  socket.on("error", () => {});
  yield* Effect.callback<void>((resume) => {
    socket.once("connect", () => resume(Effect.void));
  });
  return {
    destroy: Effect.sync(() => socket.destroy()),
    endedWith: Effect.callback<string>((resume) => {
      if (socket.closed) {
        resume(Effect.succeed(received));
        return;
      }
      socket.once("close", () => resume(Effect.succeed(received)));
    }),
  };
});

/**
 * Once it is answered, the Host has taken every connection the system queued for it before this
 * one: `accept` takes the first connection of the queue of pending ones
 * (https://man7.org/linux/man-pages/man2/accept.2.html).
 */
const preflightStatus = (port: number) =>
  Effect.callback<number>((resume) => {
    const sent = request(
      { host: "127.0.0.1", port, method: "OPTIONS", path: imagesPath, agent: false },
      (response) => {
        response.resume();
        response.on("end", () => resume(Effect.succeed(response.statusCode ?? 0)));
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end();
    return Effect.sync(() => sent.destroy());
  });

const nonLoopbackAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((entry) => entry !== undefined && !entry.internal && entry.family === "IPv4")
  .map((entry) => entry?.address ?? "");

const newerMigrations = [
  ...coreMigrations,
  {
    id: coreMigrations.length + 1,
    name: "a-later-step",
    up: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE later_things (id TEXT)`;
    }),
  },
];

const tablesIn = (dataFolder: string) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row["name"]));
  } finally {
    db.close();
  }
};

const wholeList = (client: HostClient) =>
  client.OpenList().pipe(
    Stream.runHead,
    Effect.map((head) => {
      const whole = Option.getOrThrow(head);
      return whole._tag === "WholeList" ? whole.projects : assert.fail(`first came ${whole._tag}`);
    }),
  );

const projectAndTwoSessions = (host: RunningHost) =>
  asClient(host, (client) =>
    Effect.gen(function* () {
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const first = yield* client.StartSession({ projectId: project.id });
      const second = yield* client.StartSession({ projectId: project.id });
      return [project.id, first.id, second.id];
    }),
  );

describe("the Host", () => {
  it.effect("makes the Project for a folder and gives the same Project for that folder again", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const [project, again] = yield* asClient(host, (client) =>
        Effect.all([
          client.ProjectForFolder({ folder: "/Users/someone/code/app" }),
          client.ProjectForFolder({ folder: "/Users/someone/code/app/" }),
        ]),
      );

      assert.strictEqual(project.folder, "/Users/someone/code/app");
      assert.deepStrictEqual(again, project);
    }),
  );

  it.effect(
    "keeps a Project and its new Session when it is stopped and started again on the same Data Folder",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;

        const { project, session } = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) =>
            asClient(host, (client) =>
              Effect.gen(function* () {
                const project = yield* client.ProjectForFolder({
                  folder: "/Users/someone/code/app",
                });
                const session = yield* client.StartSession({ projectId: project.id });
                return { project, session };
              }),
            ),
          ),
        );
        const restarted = yield* hostOn(dataFolder);
        const listed = yield* asClient(restarted, wholeList);

        assert.strictEqual(session.projectId, project.id);
        assert.isNull(session.title);
        assert.deepStrictEqual(
          listed.map(({ project, sessions }) => ({ project, sessions })),
          [{ project, sessions: [session] }],
        );
      }),
  );

  it.effect("refuses a connection without valid access", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const exit = yield* Effect.scoped(
        Effect.flatMap(
          connectToHost({ url: host.url, access: Redacted.make("not-the-access") }),
          (client) => Effect.exit(client.DescribeHost()),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "RpcClientError");
    }),
  );

  it.effect("refuses a request without valid access on an open connection", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const [refused, accepted] = yield* Effect.scoped(
        Effect.gen(function* () {
          const refusing = yield* clientSendingAccess(host, "not-the-access");
          const accepting = yield* clientSendingAccess(host, Redacted.value(access));
          return [
            yield* Effect.flip(refusing.DescribeHost()),
            yield* wholeList(accepting),
          ] as const;
        }),
      );

      assert.strictEqual(refused._tag, "AccessRefused");
      assert.deepStrictEqual(accepted, []);
    }),
  );

  it.effect(
    "refuses a request on a Queued Message whose message or image has a malformed id, and keeps no Receipt",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder);
        const [, sessionId] = yield* projectAndTwoSessions(host);
        const queueReceipts = () => {
          const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
          const kept = db.prepare("SELECT 1 FROM receipts WHERE kind LIKE '%Queue%'").all();
          db.close();
          return kept.length;
        };
        const client = yield* Effect.flatMap(
          clientLayers(host, Redacted.value(access)),
          (services) => RpcClient.make(UncheckedQueueRpcs).pipe(Effect.provideContext(services)),
        );
        const of = (messageId: string) => ({
          requestId: randomUUID(),
          sessionId: sessionId ?? assert.fail("No Session began."),
          messageId,
        });
        const each = (messageId: string) =>
          Effect.all([
            Effect.exit(client.SendQueuedNow(of(messageId))),
            Effect.exit(client.EditQueuedMessage({ ...of(messageId), text: "Hi.", images: [] })),
            Effect.exit(client.RemoveQueuedMessage(of(messageId))),
            Effect.exit(client.MoveQueuedMessage({ ...of(messageId), move: "up" })),
          ]);

        const malformed = [
          ...(yield* each("")),
          ...(yield* each("message-1")),
          yield* Effect.exit(
            client.EditQueuedMessage({ ...of(randomUUID()), text: "Hi.", images: ["../image"] }),
          ),
        ];
        const receiptsOfMalformed = queueReceipts();
        const wellFormed = yield* each(randomUUID());

        assert.strictEqual(malformed.length, 9);
        assert.isTrue(malformed.every(Exit.isFailure));
        assert.strictEqual(receiptsOfMalformed, 0);
        assert.deepStrictEqual(
          wellFormed.map((exit) => (Exit.isSuccess(exit) ? exit.value : exit._tag)),
          ["alreadySent", "notQueued", "notQueued", "notQueued"],
        );
        assert.strictEqual(queueReceipts(), 4);
      }),
  );

  it.effect("tells a Client of another connection version that it is refused, and why", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const close = yield* closeOfBareSocket(host.url, [
        "dm-bench.999",
        `${accessProtocolPrefix}${Redacted.value(access)}`,
      ]);

      assert.strictEqual(close.code, 4001);
      assert.include(close.reason, `connection version ${connectionVersion}`);
    }),
  );

  it.effect(
    "refuses a Client of each earlier connection version, and names the one it offered",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        for (let version = 1; version < connectionVersion; version += 1) {
          const close = yield* closeOfBareSocket(host.url, [
            versionProtocol(version),
            `${accessProtocolPrefix}${Redacted.value(access)}`,
          ]);

          assert.strictEqual(close.code, 4001, `version ${version}`);
          assert.include(
            close.reason,
            `connection version ${connectionVersion} and the Client offered dm-bench.${version}.`,
          );
        }
      }),
  );

  it.effect("accepts a Client that offers its own version among others", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const listed = yield* Effect.scoped(
        Effect.flatMap(
          clientSendingAccess(host, Redacted.value(access), [
            "dm-bench.999",
            versionProtocol(connectionVersion),
          ]),
          wholeList,
        ),
      );

      assert.deepStrictEqual(listed, []);
    }),
  );

  it.effect("refuses to start with an access that a Client cannot send", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        Effect.scoped(hostOn(yield* throwawayDataFolder, { access: Redacted.make("has a space") })),
      );

      assert.strictEqual(refused._tag, "HostStartRefused");
    }),
  );

  it.effect("listens on the loopback address only", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      assert.isTrue(host.url.startsWith(`ws://127.0.0.1:${host.port}/`));
      assert.isTrue(yield* tcpConnects("127.0.0.1", host.port));
      for (const address of nonLoopbackAddresses) {
        assert.isFalse(yield* tcpConnects(address, host.port), `reachable on ${address}`);
      }
    }),
  );

  it.effect("starts and answers with an empty list of Modules", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });

      assert.deepStrictEqual(yield* asClient(host, wholeList), []);
    }),
  );

  it.effect("refuses to start on a migration it does not know, and changes nothing", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const project = yield* Effect.scoped(
        Effect.flatMap(hostOn(dataFolder, { migrations: newerMigrations }), (host) =>
          asClient(host, (client) =>
            client.ProjectForFolder({ folder: "/Users/someone/code/app" }),
          ),
        ),
      );
      const before = readFileSync(join(dataFolder, databaseFileName));

      const refused = yield* Effect.flip(Effect.scoped(hostOn(dataFolder)));

      assert.strictEqual(refused._tag, "HostStartRefused");
      assert.include(refused.message, `migration ${newerMigrations.length} "a-later-step"`);
      assert.isTrue(readFileSync(join(dataFolder, databaseFileName)).equals(before));
      const newer = yield* hostOn(dataFolder, { migrations: newerMigrations });
      const listed = yield* asClient(newer, wholeList);
      assert.deepStrictEqual(
        listed.map((entry) => entry.project),
        [project],
      );
    }),
  );

  it.effect(
    "refuses to start on a migration it does not know and changes nothing, also after a newer Host was cut off",
    () =>
      Effect.gen(function* () {
        const running = yield* throwawayDataFolder;
        const cutOff = yield* throwawayDataFolder;
        const newer = yield* hostOn(running, { migrations: newerMigrations });
        yield* asClient(newer, (client) =>
          client.ProjectForFolder({ folder: "/Users/someone/code/app" }),
        );
        // What a newer Host leaves behind when it is cut off: its file and its write-ahead log.
        for (const file of [databaseFileName, `${databaseFileName}-wal`]) {
          copyFileSync(join(running, file), join(cutOff, file));
        }
        const files = [databaseFileName, `${databaseFileName}-wal`].map((file) =>
          join(cutOff, file),
        );
        const before = files.map((file) => readFileSync(file));

        const refused = yield* Effect.flip(Effect.scoped(hostOn(cutOff)));

        assert.strictEqual(refused._tag, "HostStartRefused");
        assert.isTrue(files.every(existsSync));
        assert.isTrue(
          files.every((file, index) => readFileSync(file).equals(before[index] ?? Buffer.alloc(0))),
        );
      }),
  );

  it.effect("gives Projects and Sessions random ids", () =>
    Effect.gen(function* () {
      const one = yield* projectAndTwoSessions(yield* hostOn(yield* throwawayDataFolder));
      const other = yield* projectAndTwoSessions(yield* hostOn(yield* throwawayDataFolder));

      assert.strictEqual(new Set([...one, ...other]).size, 6);
      for (const id of [...one, ...other]) {
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
      }
    }),
  );

  it.effect(
    "tells a Client its id: the same after a restart on its Data Folder, another on another Data Folder",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;

        const first = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) =>
            asClient(host, (client) => client.DescribeHost()),
          ),
        );
        const restarted = yield* asClient(yield* hostOn(dataFolder), (client) =>
          client.DescribeHost(),
        );
        const other = yield* asClient(yield* hostOn(yield* throwawayDataFolder), (client) =>
          client.DescribeHost(),
        );

        assert.match(
          first.id,
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
        );
        assert.strictEqual(restarted.id, first.id);
        assert.notStrictEqual(other.id, first.id);
      }),
  );

  it.effect(
    "dates a new Session's last activity by its Host's clock and keeps the dates rising, also within one millisecond",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const { project, sameInstant } = yield* asClient(host, (client) =>
          Effect.gen(function* () {
            const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const sameInstant = [
              yield* client.StartSession({ projectId: project.id }),
              yield* client.StartSession({ projectId: project.id }),
              yield* client.StartSession({ projectId: project.id }),
            ];
            return { project, sameInstant };
          }),
        );
        yield* TestClock.adjust("1 hour");
        const { later, listed } = yield* asClient(host, (client) =>
          Effect.gen(function* () {
            const later = yield* client.StartSession({ projectId: project.id });
            return { later, listed: yield* wholeList(client) };
          }),
        );
        const started = [...sameInstant, later];

        assert.deepStrictEqual(
          started.map((session) => DateTime.toEpochMillis(session.lastActivity)),
          [0, 1, 2, 3_600_000],
        );
        // The list holds each Project's Sessions with the newest activity first.
        assert.deepStrictEqual(
          listed.flatMap((entry) => entry.sessions),
          started.toReversed(),
        );
      }),
  );

  it.effect(
    "keeps the order of the Sessions a DM Bench without Session dates started: the last started changed last",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const app = yield* projectSavedBy(dataFolder, 1, "/Users/someone/code/app");
        const site = yield* projectSavedBy(dataFolder, 1, "/Users/someone/code/site");
        // The Sessions as a DM Bench of migration 1 saved them: app's first, site's, app's second.
        const started = [
          ["a1000000-0000-4000-8000-000000000000", app.id],
          ["b1000000-0000-4000-8000-000000000000", site.id],
          ["a2000000-0000-4000-8000-000000000000", app.id],
        ] as const;
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        for (const [id, projectId] of started) {
          db.prepare("INSERT INTO sessions (id, project_id) VALUES (?, ?)").run(id, projectId);
        }
        db.close();

        const listed = yield* asClient(yield* hostOn(dataFolder), wholeList);
        const byDate: ReadonlyArray<string> = listed
          .flatMap((entry) => entry.sessions)
          .toSorted(
            (a, b) =>
              DateTime.toEpochMillis(a.lastActivity) - DateTime.toEpochMillis(b.lastActivity),
          )
          .map((session) => session.id);

        assert.deepStrictEqual(
          byDate,
          started.map(([id]) => id),
        );
      }),
  );

  it.effect(
    "starts with no Harness Adapter: it says so, opens a Session, and refuses a message with the reason, which gives the Session no title and makes no title call",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });

        const { described, listed, opened, refused, reopened } = yield* asClient(host, (client) =>
          Effect.gen(function* () {
            const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const session = yield* client.StartSession({ projectId: project.id });
            const refused = yield* Effect.flip(
              client.SendMessage({
                sessionId: session.id,
                itemId: SessionItemId.make(randomUUID()),
                text: "Hello",
              }),
            );
            const firstUpdate = (sessionId: SessionId) =>
              client.OpenSession({ sessionId }).pipe(Stream.runHead);
            yield* TestClock.adjust("1 minute");
            return {
              described: yield* client.DescribeHost(),
              listed: yield* wholeList(client),
              opened: yield* firstUpdate(session.id),
              refused,
              reopened: yield* Effect.flip(firstUpdate(SessionId.make("no-such-session"))),
            };
          }),
        );

        assert.isNull(described.harness);
        assert.strictEqual(
          refused._tag === "SendRefused" ? refused.reason : refused._tag,
          "noHarness",
        );
        assert.include(refused.message, "No Harness Adapter");
        assert.deepStrictEqual(
          listed.flatMap(({ sessions }) => sessions.map((row) => row.title)),
          [null],
        );
        assert.isTrue(Option.isSome(opened));
        const whole = Option.getOrThrow(opened);
        assert.strictEqual(whole._tag, "WholeSession");
        assert.deepStrictEqual(whole._tag === "WholeSession" ? whole.items : null, []);
        assert.strictEqual(whole._tag === "WholeSession" ? whole.session.newestChange : -1, 0);
        assert.strictEqual(reopened._tag, "SessionNotFound");
      }),
  );

  it.effect("refuses a message whose id is no UUID its Client made", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });

      const refused = yield* asClient(host, (client) =>
        Effect.gen(function* () {
          const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
          const session = yield* client.StartSession({ projectId: project.id });
          return yield* Effect.flip(
            client.SendMessage({
              sessionId: session.id,
              itemId: SessionItemId.make("not-a-uuid"),
              text: "Hello",
            }),
          );
        }),
      );

      assert.strictEqual(
        refused._tag === "SendRefused" ? refused.reason : refused._tag,
        "itemIdInvalid",
      );
    }),
  );

  it.effect("keeps no table of a Module in its database", () =>
    Effect.gen(function* () {
      const withoutModules = yield* throwawayDataFolder;
      const withAModule = yield* throwawayDataFolder;
      yield* Effect.scoped(hostOn(withoutModules, { modules: [] }));
      yield* Effect.scoped(hostOn(withAModule, { modules: [{ id: "a-module" }] }));

      assert.deepStrictEqual(tablesIn(withAModule), tablesIn(withoutModules));
    }),
  );

  it.effect(
    "passes on a Session Item of a kind it does not know, as a newer DM Bench saved it, without an error",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [, sessionId] = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), projectAndTwoSessions),
        );
        // A Session Item as a newer DM Bench saves a kind of its own.
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        db.prepare(
          `INSERT INTO session_items (session_id, id, raw_id, kind, turn_id, closing, position, content)
           VALUES (?, 'an-item-of-a-later-kind', NULL, 'Widget', NULL, 'completed', 0, ?)`,
        ).run(sessionId ?? "", JSON.stringify({ _tag: "Widget", shape: "round" }));
        db.close();

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          client.OpenSession({ sessionId: SessionId.make(sessionId ?? "") }).pipe(Stream.runHead),
        );

        const whole = Option.getOrThrow(opened);
        assert.deepStrictEqual(
          whole._tag === "WholeSession"
            ? whole.items.map((item) => ({ id: item.id, content: item.content }))
            : [],
          [
            {
              id: SessionItemId.make("an-item-of-a-later-kind"),
              content: new OtherKind({ kind: "Widget" }),
            },
          ],
        );
      }),
  );

  it.effect(
    "opens a permission saved before a permission had a detail, a change or its offer of Allow for this Session, with none",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [, sessionId] = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), projectAndTwoSessions),
        );
        // A permission as DM Bench saved it at connection version 18.
        const saved = {
          _tag: "HarnessRequest",
          request: {
            _tag: "Permission",
            tool: "Write",
            asked: "/scratch/work/notes.txt",
            toolCall: "the-write",
            sentence: null,
            reason: null,
            blockedPath: null,
            answer: { _tag: "Allow" },
          },
        };
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        db.prepare(
          `INSERT INTO session_items (session_id, id, raw_id, kind, turn_id, closing, position, content)
         VALUES (?, 'a-permission', NULL, 'HarnessRequest', NULL, 'completed', 0, ?)`,
        ).run(sessionId ?? "", JSON.stringify(saved));
        db.close();

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          client.OpenSession({ sessionId: SessionId.make(sessionId ?? "") }).pipe(Stream.runHead),
        );

        const whole = Option.getOrThrow(opened);
        assert.deepStrictEqual(
          whole._tag === "WholeSession" ? whole.items.map((item) => item.content) : [],
          [
            new HarnessRequest({
              request: new Permission({
                tool: "Write",
                asked: "/scratch/work/notes.txt",
                detail: null,
                change: null,
                toolCall: SessionItemId.make("the-write"),
                sentence: null,
                reason: null,
                blockedPath: null,
                offersAllowForSession: false,
                answer: new Allow({}),
              }),
            }),
          ],
        );
      }),
  );
});

const sessionSavedBy = (dataFolder: string, migrations: number) =>
  Effect.gen(function* () {
    const project = yield* projectSavedBy(dataFolder, migrations, "/Users/someone/code/app");
    const sessionId = "a1000000-0000-4000-8000-000000000000";
    const db = new DatabaseSync(join(dataFolder, databaseFileName));
    db.prepare("INSERT INTO sessions (id, project_id, changed_at) VALUES (?, ?, 1)").run(
      sessionId,
      project.id,
    );
    db.close();
    return sessionId;
  });

const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

describe("the Host's stop", () => {
  it.effect(
    "ends at once a connection that has sent nothing, as Chromium keeps one open after storing images (CI run 52244138478)",
    () =>
      Effect.gen(function* () {
        const run = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(run, Exit.void));
        const host = yield* hostOn(yield* throwawayDataFolder).pipe(Scope.provide(run));
        const silent = yield* silentConnection(host.port);
        assert.strictEqual(yield* preflightStatus(host.port), 204);

        const stopping = yield* Effect.forkDetach(Scope.close(run, Exit.void));
        yield* Effect.addFinalizer(() => Effect.andThen(silent.destroy, Fiber.await(stopping)));
        const sent = yield* silent.endedWith;
        yield* Fiber.join(stopping);

        assert.strictEqual(sent, "");
        assert.isFalse(yield* tcpConnects("127.0.0.1", host.port));
      }),
  );
});

describe("what a Session is set to", () => {
  it.effect(
    "a new Session is on Full access with Plan off, and with no Harness Adapter nothing is declared",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });

        const [, sessionId] = yield* projectAndTwoSessions(host);
        const opened = yield* asClient(host, (client) =>
          settingsOf(client, SessionId.make(sessionId ?? "")),
        );

        assert.deepStrictEqual(
          opened,
          new SettingsOfSession({
            settings: new SessionSettings({ permissionMode: "fullAccess", plan: false }),
            declared: new HarnessDeclarations({ permissionModes: [], plan: false }),
            revision: opened.revision,
          }),
        );
      }),
  );

  it.effect("refuses a value the Harness Adapter does not declare, with the reason", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });
      const [, id] = yield* projectAndTwoSessions(host);
      const sessionId = SessionId.make(id ?? "");

      const { mode, plan, after } = yield* asClient(host, (client) =>
        Effect.gen(function* () {
          const mode = yield* Effect.flip(
            client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" }),
          );
          const plan = yield* Effect.flip(client.ChangeSessionSettings({ sessionId, plan: true }));
          return { mode, plan, after: yield* settingsOf(client, sessionId) };
        }),
      );

      assert.strictEqual(mode._tag === "SettingsRefused" ? mode.reason : mode._tag, "notDeclared");
      assert.include(mode.message, "does not declare the Permission Mode askForApproval");
      assert.strictEqual(plan._tag === "SettingsRefused" ? plan.reason : plan._tag, "notDeclared");
      assert.include(plan.message, "does not declare Plan");
      assert.deepStrictEqual(
        after.settings,
        new SessionSettings({ permissionMode: "fullAccess", plan: false }),
      );
    }),
  );

  it.effect(
    "with no Harness Adapter, declares no Harness Option, refuses a pick with the reason, and takes Default",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });
        const [, id] = yield* projectAndTwoSessions(host);
        const sessionId = SessionId.make(id ?? "");

        const { picked, onDefault, after } = yield* asClient(host, (client) =>
          Effect.gen(function* () {
            const picked = yield* Effect.flip(
              client.ChangeSessionSettings({ sessionId, picks: { model: "a-model" } }),
            );
            const onDefault = yield* Effect.exit(
              client.ChangeSessionSettings({ sessionId, picks: { model: null } }),
            );
            return { picked, onDefault, after: yield* settingsOf(client, sessionId) };
          }),
        );

        assert.strictEqual(
          picked._tag === "SettingsRefused" ? picked.reason : picked._tag,
          "notDeclared",
        );
        assert.include(picked.message, "does not declare the Harness Option model");
        assert.isTrue(Exit.isSuccess(onDefault));
        assert.deepStrictEqual(after.settings.picks, {});
        assert.deepStrictEqual(after.declared.options, []);
        assert.deepStrictEqual(after.declared.unsupportedModes, []);
      }),
  );

  it.effect("refuses the settings of a Session it does not have", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });
      const sessionId = SessionId.make("no-such-session");

      const { changed, opened } = yield* asClient(host, (client) =>
        Effect.all({
          opened: Effect.flip(client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead)),
          changed: Effect.flip(client.ChangeSessionSettings({ sessionId, plan: false })),
        }),
      );

      assert.strictEqual(opened._tag, "SessionNotFound");
      assert.strictEqual(
        changed._tag === "SettingsRefused" ? changed.reason : changed._tag,
        "sessionNotFound",
      );
    }),
  );

  it.effect(
    "a Session saved before DM Bench kept Permission Modes is on Full access with Plan off",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const older = yield* sessionSavedBy(dataFolder, 6);

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          settingsOf(client, SessionId.make(older)),
        );

        assert.deepStrictEqual(
          opened.settings,
          new SessionSettings({ permissionMode: "fullAccess", plan: false }),
        );
      }),
  );

  it.effect(
    "a Session saved before DM Bench kept picks of Harness Options has every option on Default",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const older = yield* sessionSavedBy(dataFolder, 7);

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          settingsOf(client, SessionId.make(older)),
        );

        assert.deepStrictEqual(opened.settings.picks, {});
        assert.include(tablesIn(dataFolder), "harness_option_picks");
      }),
  );
});

const connected = (host: RunningHost) =>
  TestClock.withLive(connectToHost({ url: host.url, access }));

const followList = Effect.fnUntraced(function* (client: HostClient) {
  const received = yield* Queue.unbounded<ListUpdate>();
  yield* client.OpenList().pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const taken: Array<ListUpdate> = [];
  const until = (done: (update: ListUpdate) => boolean) =>
    Effect.gen(function* () {
      for (;;) {
        const update = yield* Queue.take(received);
        taken.push(update);
        if (done(update)) {
          return [...taken];
        }
      }
    });
  yield* until((update) => update._tag === "WholeList");
  return { until };
});

const startedRow = (id: string) => (update: ListUpdate) =>
  update._tag === "SessionStarted" && update.row.id === id;

describe("the list of Projects and Sessions", () => {
  it.effect(
    "gives the complete list first: every Project in the order added, each with its Sessions' rows, the newest activity first, and a Project without Sessions",
    () =>
      Effect.gen(function* () {
        const client = yield* connected(yield* hostOn(yield* throwawayDataFolder));
        const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const site = yield* client.ProjectForFolder({ folder: "/Users/someone/code/site" });
        const empty = yield* client.ProjectForFolder({ folder: "/Users/someone/code/empty" });
        const older = yield* client.StartSession({ projectId: app.id });
        yield* TestClock.adjust("1 minute");
        const ofSite = yield* client.StartSession({ projectId: site.id });
        yield* TestClock.adjust("1 minute");
        const newer = yield* client.StartSession({ projectId: app.id });

        const listed = yield* wholeList(client);

        assert.deepStrictEqual(listed, [
          new ProjectWithSessions({ project: app, sessions: [newer, older] }),
          new ProjectWithSessions({ project: site, sessions: [ofSite] }),
          new ProjectWithSessions({ project: empty, sessions: [] }),
        ]);
        assert.deepStrictEqual(
          [older, ofSite, newer].map((row) => [
            row.title,
            DateTime.toEpochMillis(row.lastActivity),
          ]),
          [
            [null, 0],
            [null, 60_000],
            [null, 120_000],
          ],
        );
      }),
  );

  it.effect(
    "tells every subscribed Client a Project made for a folder and a Session started, in the order they were saved, and no second Project for a folder that is one",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const followers = [
          yield* followList(yield* connected(host)),
          yield* followList(yield* connected(host)),
        ];
        const client = yield* connected(host);

        const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const inApp = yield* client.StartSession({ projectId: app.id });
        const site = yield* client.ProjectForFolder({ folder: "/Users/someone/code/site" });
        const appAgain = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app/" });
        const inSite = yield* client.StartSession({ projectId: site.id });

        assert.deepStrictEqual(appAgain, app);
        for (const follower of followers) {
          assert.deepStrictEqual(yield* follower.until(startedRow(inSite.id)), [
            new WholeList({ projects: [] }),
            new ProjectAdded({ project: app }),
            new SessionStarted({ row: inApp }),
            new ProjectAdded({ project: site }),
            new SessionStarted({ row: inSite }),
          ]);
        }
      }),
  );

  it.effect(
    "gives the whole list again at a new subscribe after a lost connection, with what changed meanwhile",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const before = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connected(yield* hostOn(dataFolder));
            const follower = yield* followList(client);
            const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const first = yield* client.StartSession({ projectId: app.id });
            yield* follower.until(startedRow(first.id));
            return { app, first };
          }),
        );
        const back = yield* hostOn(dataFolder);
        const second = yield* asClient(back, (client) =>
          client.StartSession({ projectId: before.app.id }),
        );

        const again = yield* asClient(back, wholeList);

        assert.deepStrictEqual(again, [
          new ProjectWithSessions({ project: before.app, sessions: [second, before.first] }),
        ]);
      }),
  );

  it.effect(
    "opens a Data Folder saved before Sessions had titles: each Session's first message, cut short, is its title, a Session without a message has none, and its last activity is when it last changed",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const app = yield* projectSavedBy(dataFolder, 8, "/Users/someone/code/app");
        // Sessions as a DM Bench of migration 8 saved them: with two messages, with none, with
        // one short message, and with a first message of whitespace alone.
        const saved = [
          {
            id: "a1000000-0000-4000-8000-000000000000",
            changedAt: 5000,
            messages: [
              "Please   explain\n\tthe tea ceremony of Japan step by step, with its history and its tools.",
              "And now in one sentence.",
            ],
          },
          { id: "a2000000-0000-4000-8000-000000000000", changedAt: 9000, messages: [] },
          {
            id: "a3000000-0000-4000-8000-000000000000",
            changedAt: 7000,
            messages: ["Hello there"],
          },
          {
            id: "a4000000-0000-4000-8000-000000000000",
            changedAt: 3000,
            messages: [" \n ", "A message after one of whitespace alone."],
          },
        ];
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        for (const session of saved) {
          db.prepare("INSERT INTO sessions (id, project_id, changed_at) VALUES (?, ?, ?)").run(
            session.id,
            app.id,
            session.changedAt,
          );
          for (const [position, message] of session.messages.entries()) {
            db.prepare(
              `INSERT INTO session_items (session_id, id, raw_id, kind, turn_id, closing, position, content)
               VALUES (?, ?, NULL, 'UserMessage', NULL, 'completed', ?, ?)`,
            ).run(
              session.id,
              randomUUID(),
              position,
              JSON.stringify({ _tag: "UserMessage", text: message, sentBy: "window" }),
            );
          }
        }
        db.close();

        const listed = yield* asClient(yield* hostOn(dataFolder), wholeList);

        assert.deepStrictEqual(
          listed.flatMap((entry) =>
            entry.sessions.map((row) => [
              row.id,
              row.title,
              DateTime.toEpochMillis(row.lastActivity),
            ]),
          ),
          [
            ["a2000000-0000-4000-8000-000000000000", null, 9000],
            ["a3000000-0000-4000-8000-000000000000", "Hello there", 7000],
            [
              "a1000000-0000-4000-8000-000000000000",
              "Please explain the tea ceremony of Japan step by s…",
              5000,
            ],
            ["a4000000-0000-4000-8000-000000000000", null, 3000],
          ],
        );
      }),
  );
});

const titlesIn = (projects: ReadonlyArray<ProjectWithSessions>) =>
  Object.fromEntries(
    projects.flatMap(({ sessions }) => sessions.map((row) => [row.id, row.title] as const)),
  );

const renamedRow = (id: string) => (update: ListUpdate) =>
  update._tag === "SessionRowChanged" && update.row.id === id;

describe("renaming a Session", () => {
  it.effect(
    "saves the new title with its whitespace collapsed, every subscribed Client gets the row with it, and it is there after the Host was stopped and started again",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { renamed, told } = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder);
            const client = yield* connected(host);
            const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const session = yield* client.StartSession({ projectId: project.id });
            yield* TestClock.adjust("1 minute");
            const other = yield* client.StartSession({ projectId: project.id });
            const followers = [
              yield* followList(yield* connected(host)),
              yield* followList(yield* connected(host)),
            ];

            yield* client.RenameSession({
              sessionId: session.id,
              title: "  The \n lighthouse\t lens  ",
            });

            const told = [];
            for (const follower of followers) {
              told.push(yield* follower.until(renamedRow(session.id)));
            }
            return { renamed: { session, other }, told };
          }),
        );
        const listed = yield* asClient(yield* hostOn(dataFolder), wholeList);

        const row = new SessionRowChanged({
          row: new SessionRow({
            id: renamed.session.id,
            projectId: renamed.session.projectId,
            title: "The lighthouse lens",
            state: renamed.session.state,
            openRequest: renamed.session.openRequest,
            lastActivity: renamed.session.lastActivity,
            turnEnd: renamed.session.turnEnd,
            lastSeen: renamed.session.lastSeen,
          }),
        });
        for (const updates of told) {
          assert.deepStrictEqual(updates.slice(1), [row]);
        }
        assert.deepStrictEqual(titlesIn(listed), {
          [renamed.session.id]: "The lighthouse lens",
          [renamed.other.id]: null,
        });
        // A rename is no activity: the Session keeps its place.
        assert.deepStrictEqual(
          listed[0]?.sessions.map((entry) => entry.id),
          [renamed.other.id, renamed.session.id],
        );
      }),
  );

  it.effect("cuts a title longer than 200 characters at 200, never inside a character", () =>
    Effect.gen(function* () {
      const client = yield* connected(yield* hostOn(yield* throwawayDataFolder));
      const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
      const plain = yield* client.StartSession({ projectId: project.id });
      const emoji = yield* client.StartSession({ projectId: project.id });

      yield* client.RenameSession({ sessionId: plain.id, title: "a".repeat(250) });
      yield* client.RenameSession({ sessionId: emoji.id, title: `${"b".repeat(199)}🍞🍞` });

      assert.deepStrictEqual(titlesIn(yield* wholeList(client)), {
        [plain.id]: "a".repeat(200),
        [emoji.id]: `${"b".repeat(199)}🍞`,
      });
    }),
  );

  it.effect(
    "refuses an empty title and a Session it does not have, with the reason, and the title stays as it was",
    () =>
      Effect.gen(function* () {
        const client = yield* connected(yield* hostOn(yield* throwawayDataFolder));
        const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const session = yield* client.StartSession({ projectId: project.id });
        yield* client.RenameSession({ sessionId: session.id, title: "Named" });
        const follower = yield* followList(client);

        const refused = yield* Effect.forEach(
          [
            { sessionId: session.id, title: "" },
            { sessionId: session.id, title: " \n\t " },
            { sessionId: SessionId.make(randomUUID()), title: "Somewhere else" },
          ],
          (rename) => Effect.flip(client.RenameSession(rename)),
        );
        const fence = yield* client.ProjectForFolder({ folder: "/Users/someone/code/fence" });
        const told = yield* follower.until(
          (update) => update._tag === "ProjectAdded" && update.project.id === fence.id,
        );

        assert.deepStrictEqual(
          refused.map((error) =>
            error._tag === "RenameRefused" ? [error.reason, error.message] : [error._tag],
          ),
          [
            ["titleEmpty", "A Session's title cannot be empty."],
            ["titleEmpty", "A Session's title cannot be empty."],
            ["sessionNotFound", "The Host has no such Session."],
          ],
        );
        assert.deepStrictEqual(
          told.slice(1).map((update) => update._tag),
          ["ProjectAdded"],
        );
        assert.deepStrictEqual(titlesIn(yield* wholeList(client)), { [session.id]: "Named" });
      }),
  );

  it.effect(
    "under fresh request ids, the same rename asked again is carried out again, after another one",
    () =>
      Effect.gen(function* () {
        const client = yield* connected(yield* hostOn(yield* throwawayDataFolder));
        const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const session = yield* client.StartSession({ projectId: project.id });
        const follower = yield* followList(client);

        yield* client.RenameSession({ sessionId: session.id, title: "First" });
        yield* client.RenameSession({ sessionId: session.id, title: "Second" });
        yield* client.RenameSession({ sessionId: session.id, title: "First" });
        const told = yield* follower.until(
          (update) => update._tag === "SessionRowChanged" && update.row.title === "First",
        );
        const again = yield* follower.until(
          (update) => update._tag === "SessionRowChanged" && update.row.title === "First",
        );

        assert.deepStrictEqual(
          again
            .slice(1)
            .map((update) => (update._tag === "SessionRowChanged" ? update.row.title : null)),
          ["First", "Second", "First"],
        );
        assert.strictEqual(told.length, 2);
        assert.deepStrictEqual(titlesIn(yield* wholeList(client)), { [session.id]: "First" });
      }),
  );
});

const lastSeenIn = (listed: ReadonlyArray<ProjectWithSessions>) =>
  Object.fromEntries(
    listed.flatMap(({ sessions }) =>
      sessions.map((row) => [
        row.id,
        row.lastSeen === null ? null : DateTime.toEpochMillis(row.lastSeen),
      ]),
    ),
  );

const seenChangesOf = (id: string, updates: ReadonlyArray<ListUpdate>) =>
  updates.flatMap((update) =>
    update._tag === "SessionRowChanged" && update.row.id === id
      ? [update.row.lastSeen === null ? null : DateTime.toEpochMillis(update.row.lastSeen)]
      : [],
  );

describe("when the user last saw a Session", () => {
  it.effect(
    "a new Session was never seen; telling the Host that it was seen sets the date by the Host's clock, and the row arrives at every subscribed Client with it",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const followers = [
          yield* followList(yield* connected(host)),
          yield* followList(yield* connected(host)),
        ];
        const client = yield* connected(host);
        const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const started = yield* client.StartSession({ projectId: app.id });
        yield* TestClock.adjust("1 minute");

        yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });

        assert.isNull(started.lastSeen);
        for (const follower of followers) {
          const told = yield* follower.until(
            (update) => update._tag === "SessionRowChanged" && update.row.id === started.id,
          );
          assert.deepStrictEqual(seenChangesOf(started.id, told), [60_000]);
        }
        assert.deepStrictEqual(lastSeenIn(yield* wholeList(client)), { [started.id]: 60_000 });
      }),
  );

  it.effect(
    "only moves forward: of two tellings the later one stands, in either order of arrival, and telling it twice changes nothing",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const follower = yield* followList(yield* connected(host));
        const client = yield* connected(host);
        const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const started = yield* client.StartSession({ projectId: app.id });

        yield* TestClock.setTime(120_000);
        yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });
        yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });
        const twice = lastSeenIn(yield* wholeList(client));
        // A telling made earlier by the Host's clock that arrives after the later one.
        yield* TestClock.setTime(60_000);
        yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });
        const earlierAfterLater = lastSeenIn(yield* wholeList(client));
        yield* TestClock.setTime(180_000);
        yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });

        const told = yield* follower.until(
          (update) =>
            update._tag === "SessionRowChanged" &&
            update.row.id === started.id &&
            seenChangesOf(started.id, [update])[0] === 180_000,
        );
        assert.deepStrictEqual(twice, { [started.id]: 120_000 });
        assert.deepStrictEqual(earlierAfterLater, { [started.id]: 120_000 });
        assert.deepStrictEqual(seenChangesOf(started.id, told), [120_000, 180_000]);
      }),
  );

  it.effect(
    "keeps when the user last saw a Session after the Host was stopped and started again",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const started = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) =>
            asClient(host, (client) =>
              Effect.gen(function* () {
                const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
                const started = yield* client.StartSession({ projectId: app.id });
                yield* TestClock.adjust("1 minute");
                yield* client.TellSessionSeen({ sessionId: started.id, endedTurn: null });
                return started;
              }),
            ),
          ),
        );

        const listed = yield* asClient(yield* hostOn(dataFolder), wholeList);

        assert.deepStrictEqual(lastSeenIn(listed), { [started.id]: 60_000 });
      }),
  );

  it.effect(
    "answers a telling that names a Session it does not have as for an unknown id, and changes nothing",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        yield* projectAndTwoSessions(host);

        const { after, before, refused } = yield* asClient(host, (client) =>
          Effect.gen(function* () {
            const before = yield* wholeList(client);
            yield* TestClock.adjust("1 minute");
            const refused = yield* Effect.flip(
              client.TellSessionSeen({
                sessionId: SessionId.make("no-such-session"),
                endedTurn: null,
              }),
            );
            return { before, refused, after: yield* wholeList(client) };
          }),
        );

        assert.strictEqual(refused._tag, "SessionNotFound");
        assert.strictEqual(
          refused._tag === "SessionNotFound" ? refused.sessionId : "",
          "no-such-session",
        );
        assert.deepStrictEqual(after, before);
      }),
  );

  it.effect(
    "opens a Data Folder saved by spec 2 with every Session seen at the migration, so that none shows a mark, whichever way its newest Turn ended",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        // Spec 2's DM Bench knew the first eight migrations.
        const app = yield* projectSavedBy(dataFolder, 8, "/Users/someone/code/app");
        // Sessions as spec 2 saved them, each with a Turn that ended in its own way, one
        // without a Turn, and one whose Turn ended after the Host's clock at the migration, as
        // after the clock was set back.
        const saved = [
          { id: "a1000000-0000-4000-8000-000000000000", end: "completed", at: 5000 },
          { id: "a2000000-0000-4000-8000-000000000000", end: "failed", at: 6000 },
          { id: "a3000000-0000-4000-8000-000000000000", end: "hostStopped", at: 7000 },
          { id: "a4000000-0000-4000-8000-000000000000", end: "interrupted", at: 8000 },
          { id: "a5000000-0000-4000-8000-000000000000", end: null, at: 8200 },
          { id: "a6000000-0000-4000-8000-000000000000", end: "completed", at: 9000 },
        ];
        const db = new DatabaseSync(join(dataFolder, databaseFileName));
        for (const session of saved) {
          db.prepare("INSERT INTO sessions (id, project_id, changed_at) VALUES (?, ?, ?)").run(
            session.id,
            app.id,
            session.at,
          );
          if (session.end !== null) {
            db.prepare(
              `INSERT INTO harness_conversations (id, session_id, harness, conversation_id)
               VALUES (?, ?, 'a-harness', NULL)`,
            ).run(`conversation-of-${session.id}`, session.id);
            db.prepare(
              `INSERT INTO turns (id, session_id, harness_conversation_id, started_at, ended_at, end_reason)
               VALUES (?, ?, ?, ?, ?, ?)`,
            ).run(
              `turn-of-${session.id}`,
              session.id,
              `conversation-of-${session.id}`,
              session.at - 1000,
              session.at,
              session.end,
            );
          }
        }
        db.close();
        yield* TestClock.setTime(8500);

        const listed = yield* asClient(yield* hostOn(dataFolder), wholeList);

        const rows = listed.flatMap((entry) => entry.sessions);
        const hostId = HostId.make("a-host");
        assert.deepStrictEqual(
          Object.fromEntries(
            rows.map((row) => [
              row.id,
              [
                row.turnEnd?.reason ?? null,
                row.lastSeen === null ? null : DateTime.toEpochMillis(row.lastSeen),
                Option.getOrNull(markOf(heldSessionOf(hostId, row), false)),
              ],
            ]),
          ),
          {
            "a1000000-0000-4000-8000-000000000000": ["completed", 8500, null],
            "a2000000-0000-4000-8000-000000000000": ["failed", 8500, null],
            "a3000000-0000-4000-8000-000000000000": ["hostStopped", 8500, null],
            "a4000000-0000-4000-8000-000000000000": ["interrupted", 8500, null],
            "a5000000-0000-4000-8000-000000000000": [null, 8500, null],
            "a6000000-0000-4000-8000-000000000000": ["completed", 9000, null],
          },
        );
      }),
  );
});

const benchSettingsOf = (client: HostClient) =>
  client.OpenBenchSettings().pipe(Stream.runHead, Effect.map(Option.getOrThrow));

const followBenchSettingsFromItsFirst = Effect.fnUntraced(function* (client: HostClient) {
  const received = yield* Queue.unbounded<BenchSettings>();
  yield* client.OpenBenchSettings().pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  return { next: Queue.take(received) };
});

const followBenchSettings = Effect.fnUntraced(function* (client: HostClient) {
  const follower = yield* followBenchSettingsFromItsFirst(client);
  yield* follower.next;
  return follower;
});

/** Reads the follower into `told` until it was told `settings`, as when a new subscribe gets them. */
const toldUntil = Effect.fnUntraced(function* (
  follower: { readonly next: Effect.Effect<BenchSettings> },
  settings: BenchSettings,
  told: Array<BenchSettings> = [],
) {
  while (told.length === 0 || !Equal.equals(told.at(-1), settings)) {
    told.push(yield* follower.next);
  }
  return told;
});

describe("DM Bench's own settings", () => {
  it.effect("has notifications on at first, on a new Data Folder", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const told = yield* asClient(host, benchSettingsOf);

      assert.deepStrictEqual(
        told,
        new BenchSettings({
          notifications: true,
          projectTrust: true,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        }),
      );
    }),
  );

  it.effect("has notifications on at first, on a Data Folder saved by spec 2", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      // Spec 2's DM Bench knew the first eight migrations.
      yield* sessionSavedBy(dataFolder, 8);

      const told = yield* asClient(yield* hostOn(dataFolder), benchSettingsOf);

      assert.deepStrictEqual(
        told,
        new BenchSettings({
          notifications: true,
          projectTrust: true,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        }),
      );
    }),
  );

  it.effect(
    "saves notifications switched off, tells every subscribed Client, and has them off after the Host was stopped and started again; switched on again likewise",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const switched = (notifications: boolean) =>
          Effect.scoped(
            Effect.gen(function* () {
              const host = yield* hostOn(dataFolder);
              const followers = [
                yield* followBenchSettings(yield* connected(host)),
                yield* followBenchSettings(yield* connected(host)),
              ];
              const client = yield* connected(host);

              yield* client.ChangeBenchSettings({ notifications });

              return yield* Effect.forEach(followers, (follower) => follower.next);
            }),
          );

        // Each Host is stopped before the next one starts on the same Data Folder.
        const afterRestart = Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) => asClient(host, benchSettingsOf)),
        );

        const toldOff = yield* switched(false);
        const afterRestartOff = yield* afterRestart;
        const toldOn = yield* switched(true);
        const afterRestartOn = yield* afterRestart;

        const off = new BenchSettings({
          notifications: false,
          projectTrust: true,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        });
        const on = new BenchSettings({
          notifications: true,
          projectTrust: true,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        });
        assert.deepStrictEqual(toldOff, [off, off]);
        assert.deepStrictEqual(afterRestartOff, off);
        assert.deepStrictEqual(toldOn, [on, on]);
        assert.deepStrictEqual(afterRestartOn, on);
      }),
  );

  it.effect(
    "changes nothing, tells nothing and reports no error for the value a setting already has, also asked twice",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const follower = yield* followBenchSettings(yield* connected(host));
        const client = yield* connected(host);

        const already = yield* Effect.exit(client.ChangeBenchSettings({ notifications: true }));
        const again = yield* Effect.exit(client.ChangeBenchSettings({ notifications: true }));
        const naming = yield* Effect.exit(client.ChangeBenchSettings({}));
        // A change after them, which the follower is told first if they told nothing.
        yield* client.ChangeBenchSettings({ notifications: false });
        yield* client.ChangeBenchSettings({ notifications: false });
        yield* client.ChangeBenchSettings({ notifications: true });

        assert.isTrue(Exit.isSuccess(already));
        assert.isTrue(Exit.isSuccess(again));
        assert.isTrue(Exit.isSuccess(naming));
        assert.deepStrictEqual(
          [yield* follower.next, yield* follower.next],
          [
            new BenchSettings({
              notifications: false,
              projectTrust: true,
              idleTime: 30,
              enterWhileTurnRuns: "send",
              continueCutTurns: true,
            }),
            new BenchSettings({
              notifications: true,
              projectTrust: true,
              idleTime: 30,
              enterWhileTurnRuns: "send",
              continueCutTurns: true,
            }),
          ],
        );
      }),
  );

  it.effect(
    "gives a Client that subscribes after a change the settings as changed, and then the next change",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const client = yield* connected(host);
        yield* client.ChangeBenchSettings({ notifications: false });

        const follower = yield* Effect.flatMap(connected(host), followBenchSettingsFromItsFirst);
        const first = yield* follower.next;
        yield* client.ChangeBenchSettings({ notifications: true });

        assert.deepStrictEqual(
          [first, yield* follower.next],
          [
            new BenchSettings({
              notifications: false,
              projectTrust: true,
              idleTime: 30,
              enterWhileTurnRuns: "send",
              continueCutTurns: true,
            }),
            new BenchSettings({
              notifications: true,
              projectTrust: true,
              idleTime: 30,
              enterWhileTurnRuns: "send",
              continueCutTurns: true,
            }),
          ],
        );
      }),
  );

  it.effect(
    "tells every Client the changes that two Clients make at once in one order, which ends with the settings a new subscribe gets",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const followers = [
          yield* followBenchSettings(yield* connected(host)),
          yield* followBenchSettings(yield* connected(host)),
        ];
        const [one, other] = [yield* connected(host), yield* connected(host)];

        yield* Effect.all(
          [
            one.ChangeBenchSettings({ notifications: false }),
            other.ChangeBenchSettings({ notifications: false }),
            one.ChangeBenchSettings({ notifications: true }),
            other.ChangeBenchSettings({ notifications: true }),
          ],
          { concurrency: "unbounded" },
        );
        const now = yield* benchSettingsOf(yield* connected(host));
        // A change is told only when it changed the settings, so what is told alternates from
        // off, and ends with what a new subscribe gets. Each follower is read up to that end.
        const told = yield* Effect.forEach(followers, (follower) =>
          Effect.gen(function* () {
            const seen: Array<boolean> = [];
            while (seen.length === 0 || seen.at(-1) !== now.notifications) {
              seen.push((yield* follower.next).notifications);
            }
            return seen;
          }),
        );

        const [first, second] = told;
        assert.deepStrictEqual(first, second);
        assert.deepStrictEqual(
          first,
          (first ?? []).map((_, index) => index % 2 === 1),
        );
      }),
  );
});

/** A Client whose change of DM Bench's settings sends any number as the idle time. */
const clientSendingAnyIdleTime = (host: RunningHost) =>
  Effect.flatMap(clientLayers(host, Redacted.value(access)), (services) =>
    RpcClient.make(
      RpcGroup.make(
        Rpc.make("ChangeBenchSettings", { payload: { idleTime: Schema.NullOr(Schema.Finite) } }),
      ).middleware(Access),
    ).pipe(Effect.provideContext(services)),
  );

describe("the idle time in DM Bench's own settings", () => {
  it.effect(
    "is 30 minutes on a new Data Folder and on one saved before the setting, and a Client is told it",
    () =>
      Effect.gen(function* () {
        const fresh = yield* hostOn(yield* throwawayDataFolder);
        const dataFolder = yield* throwawayDataFolder;
        // The DM Bench before the setting knew the first eighteen migrations.
        yield* sessionSavedBy(dataFolder, 18);
        const saved = yield* hostOn(dataFolder);

        assert.strictEqual((yield* asClient(fresh, benchSettingsOf)).idleTime, 30);
        assert.strictEqual((yield* asClient(saved, benchSettingsOf)).idleTime, 30);
      }),
  );

  it.effect(
    "tells every subscribed Client each change at once, and is as set after the Host was stopped and started again, never included",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const set = (idleTime: IdleTime) =>
          Effect.scoped(
            Effect.gen(function* () {
              const host = yield* hostOn(dataFolder);
              const other = yield* followBenchSettings(yield* connected(host));
              yield* (yield* connected(host)).ChangeBenchSettings({ idleTime });
              const told = yield* other.next;
              return told.idleTime;
            }),
          );
        const afterRestart = Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) => asClient(host, benchSettingsOf)),
        );

        const toldFifteen = yield* set(15);
        const fifteenAfterRestart = yield* afterRestart;
        const toldNever = yield* set(null);
        const neverAfterRestart = yield* afterRestart;
        const toldADay = yield* set(1440);
        const aDayAfterRestart = yield* afterRestart;

        assert.strictEqual(toldFifteen, 15);
        assert.deepStrictEqual(
          fifteenAfterRestart,
          new BenchSettings({
            notifications: true,
            projectTrust: true,
            idleTime: 15,
            enterWhileTurnRuns: "send",
            continueCutTurns: true,
          }),
        );
        assert.strictEqual(toldNever, null);
        assert.strictEqual(neverAfterRestart.idleTime, null);
        assert.strictEqual(toldADay, 1440);
        assert.strictEqual(aDayAfterRestart.idleTime, 1440);
      }),
  );

  it.effect("refuses a value outside its choices and changes nothing, and takes one of them", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);
      const follower = yield* followBenchSettings(yield* connected(host));
      const loose = yield* clientSendingAnyIdleTime(host);

      const refused = yield* Effect.forEach([45, 0, -30, 1441, 30.5], (idleTime) =>
        Effect.exit(loose.ChangeBenchSettings({ idleTime })),
      );
      // A change after them, which the follower is told first if one of them changed anything.
      const taken = yield* Effect.exit(loose.ChangeBenchSettings({ idleTime: 60 }));

      assert.isTrue(refused.every(Exit.isFailure));
      assert.isTrue(Exit.isSuccess(taken));
      assert.strictEqual((yield* follower.next).idleTime, 60);
      assert.strictEqual((yield* benchSettingsOf(yield* connected(host))).idleTime, 60);
    }),
  );

  it.effect(
    "keeps both of two Clients' changes of different settings made at once, and tells every Client competing idle times in one order, which ends with what a new subscribe gets",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const followers = [
          yield* followBenchSettings(yield* connected(host)),
          yield* followBenchSettings(yield* connected(host)),
        ];
        const [one, other] = [yield* connected(host), yield* connected(host)];

        yield* Effect.all(
          [
            one.ChangeBenchSettings({ idleTime: 15 }),
            other.ChangeBenchSettings({ notifications: false }),
          ],
          { concurrency: "unbounded" },
        );
        const both = yield* benchSettingsOf(yield* connected(host));
        yield* Effect.all(
          [
            one.ChangeBenchSettings({ idleTime: 60 }),
            other.ChangeBenchSettings({ idleTime: null }),
            one.ChangeBenchSettings({ idleTime: 240 }),
            other.ChangeBenchSettings({ idleTime: 1440 }),
          ],
          { concurrency: "unbounded" },
        );
        const last = yield* benchSettingsOf(yield* connected(host));
        const told = yield* Effect.forEach(followers, (follower) => toldUntil(follower, last));
        const competing = (told[0] ?? [])
          .slice((told[0] ?? []).findIndex((settings) => Equal.equals(settings, both)) + 1)
          .map((settings) => settings.idleTime);

        assert.deepStrictEqual(
          both,
          new BenchSettings({
            notifications: false,
            projectTrust: true,
            idleTime: 15,
            enterWhileTurnRuns: "send",
            continueCutTurns: true,
          }),
        );
        assert.deepStrictEqual(told[0], told[1]);
        assert.sameMembers(competing, [60, null, 240, 1440]);
        assert.strictEqual(competing.at(-1), last.idleTime);
      }),
  );

  it.effect(
    "keeps a change of the idle time the Host took and told every subscribed Client, also when its requester is interrupted after that, and a Client that subscribes later gets it",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const follower = yield* followBenchSettings(yield* connected(host));
        const requester = yield* Scope.make();
        const client = yield* connected(host).pipe(Scope.provide(requester));

        const asking = yield* Effect.forkChild(client.ChangeBenchSettings({ idleTime: 240 }));
        const told = yield* follower.next;
        yield* Fiber.interrupt(asking);
        yield* Scope.close(requester, Exit.void);
        const later = yield* Effect.flatMap(connected(host), followBenchSettingsFromItsFirst);

        assert.strictEqual(told.idleTime, 240);
        assert.strictEqual((yield* later.next).idleTime, 240);
        assert.strictEqual((yield* benchSettingsOf(yield* connected(host))).idleTime, 240);
      }),
  );

  it.effect(
    "keeps no change of the idle time it did not tell, when each requester is interrupted right after asking",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const follower = yield* followBenchSettings(yield* connected(host));
        const reader = yield* connected(host);
        const asked: Array<IdleTime> = [];
        const told: Array<BenchSettings> = [];
        const toldUpToNow = Effect.tap(benchSettingsOf(reader), (now) =>
          toldUntil(follower, now, told),
        );

        for (const [round, idleTime] of ([15, 60, 240, 1440, null] as const).entries()) {
          const requester = yield* Scope.make();
          const client = yield* connected(host).pipe(Scope.provide(requester));
          const asking = yield* Effect.forkChild(client.ChangeBenchSettings({ idleTime }));
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(asking);
          yield* Scope.close(requester, Exit.void);
          asked.push(idleTime);
          yield* reader.ChangeBenchSettings({ notifications: round % 2 === 1 });
          yield* toldUpToNow;
        }
        yield* reader.ChangeBenchSettings({ projectTrust: false });
        const last = yield* toldUpToNow;

        const toldIdleTimes = told.map((settings) => settings.idleTime);
        assert.isTrue(toldIdleTimes.every((each) => each === 30 || asked.includes(each)));
        assert.include(toldIdleTimes, last.idleTime);
        assert.isFalse(last.projectTrust);
      }),
  );
});

const projectsOf = (client: HostClient) =>
  Effect.map(wholeList(client), (listed) => listed.map(({ project }) => project));

const projectChanged = (id: string) => (update: ListUpdate) =>
  update._tag === "ProjectChanged" && update.project.id === id;

describe("the switches for Project Trust", () => {
  it.effect(
    "are on for all Projects and for each one at first, on a new Data Folder and on one saved before the switches",
    () =>
      Effect.gen(function* () {
        const fresh = yield* connected(yield* hostOn(yield* throwawayDataFolder));
        const made = yield* fresh.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const dataFolder = yield* throwawayDataFolder;
        yield* sessionSavedBy(dataFolder, 17);
        const saved = yield* connected(yield* hostOn(dataFolder));

        assert.isTrue(made.projectTrust);
        assert.deepStrictEqual(yield* benchSettingsOf(fresh), yield* benchSettingsOf(saved));
        assert.deepStrictEqual(
          yield* benchSettingsOf(saved),
          new BenchSettings({
            notifications: true,
            projectTrust: true,
            idleTime: 30,
            enterWhileTurnRuns: "send",
            continueCutTurns: true,
          }),
        );
        assert.deepStrictEqual(
          (yield* projectsOf(saved)).map(({ folder, projectTrust }) => [folder, projectTrust]),
          [["/Users/someone/code/app", true]],
        );
      }),
  );

  it.effect(
    "tells every subscribed Client a Project switched off and on again at once, with the other Project as it was, and has it off after the Host was stopped and started again",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [app, site, toldOff] = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder);
            const client = yield* connected(host);
            const madeApp = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const madeSite = yield* client.ProjectForFolder({ folder: "/Users/someone/code/site" });
            const followers = [
              yield* followList(yield* connected(host)),
              yield* followList(yield* connected(host)),
            ];

            yield* client.ChangeProjectTrust({ projectId: madeApp.id, projectTrust: false });

            const told = yield* Effect.forEach(followers, (follower) =>
              Effect.map(follower.until(projectChanged(madeApp.id)), (taken) => taken.slice(1)),
            );
            return [madeApp, madeSite, told] as const;
          }),
        );
        const afterRestart = Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) => asClient(host, projectsOf)),
        );
        const listedOff = yield* afterRestart;
        const toldOn = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder);
            const follower = yield* followList(yield* connected(host));
            yield* (yield* connected(host)).ChangeProjectTrust({
              projectId: app.id,
              projectTrust: true,
            });
            return (yield* follower.until(projectChanged(app.id))).slice(1);
          }),
        );
        const listedOn = yield* afterRestart;

        const off = new Project({ id: app.id, folder: app.folder, projectTrust: false });
        assert.deepStrictEqual(toldOff, [
          [new ProjectChanged({ project: off })],
          [new ProjectChanged({ project: off })],
        ]);
        assert.deepStrictEqual(listedOff, [off, site]);
        assert.deepStrictEqual(toldOn, [new ProjectChanged({ project: app })]);
        assert.deepStrictEqual(listedOn, [app, site]);
      }),
  );

  it.effect(
    "tells nothing and reports no error for the value a Project already has, and refuses a Project the Host does not have",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const client = yield* connected(host);
        const app = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const follower = yield* followList(yield* connected(host));

        const already = yield* Effect.exit(
          client.ChangeProjectTrust({ projectId: app.id, projectTrust: true }),
        );
        const unknown = yield* Effect.flip(
          client.ChangeProjectTrust({
            projectId: ProjectId.make(randomUUID()),
            projectTrust: false,
          }),
        );
        // A change after them, which the follower is told first if they told nothing.
        yield* client.ChangeProjectTrust({ projectId: app.id, projectTrust: false });

        assert.isTrue(Exit.isSuccess(already));
        assert.strictEqual(unknown._tag, "ProjectNotFound");
        assert.deepStrictEqual((yield* follower.until(projectChanged(app.id))).slice(1), [
          new ProjectChanged({
            project: new Project({ id: app.id, folder: app.folder, projectTrust: false }),
          }),
        ]);
      }),
  );

  it.effect(
    "tells every subscribed Client Project Trust switched off for all Projects, leaves notifications as they are, and has it off after the Host was stopped and started again",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const told = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder);
            const followers = [
              yield* followBenchSettings(yield* connected(host)),
              yield* followBenchSettings(yield* connected(host)),
            ];
            const client = yield* connected(host);
            yield* client.ChangeBenchSettings({ notifications: false });
            yield* client.ChangeBenchSettings({ projectTrust: false });
            return yield* Effect.forEach(followers, (follower) =>
              Effect.all([follower.next, follower.next]),
            );
          }),
        );
        const afterRestart = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder), (host) => asClient(host, benchSettingsOf)),
        );

        const notificationsOff = new BenchSettings({
          notifications: false,
          projectTrust: true,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        });
        const bothOff = new BenchSettings({
          notifications: false,
          projectTrust: false,
          idleTime: 30,
          enterWhileTurnRuns: "send",
          continueCutTurns: true,
        });
        assert.deepStrictEqual(told, [
          [notificationsOff, bothOff],
          [notificationsOff, bothOff],
        ]);
        assert.deepStrictEqual(afterRestart, bothOff);
      }),
  );
});

const goneFrom = (id: string) => (update: ListUpdate) =>
  update._tag === "SessionGone" && update.sessionId === id;

describe("deleting a Session", () => {
  it.effect(
    "tells every subscribed Client that the Session is gone; a new subscribe does not hold it, nor one after the Host was stopped and started again, and the other Sessions stay",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const { kept, told, whole, deleted } = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder);
            const client = yield* connected(host);
            const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
            const deleted = yield* client.StartSession({ projectId: project.id });
            const kept = yield* client.StartSession({ projectId: project.id });
            const followers = [
              yield* followList(yield* connected(host)),
              yield* followList(yield* connected(host)),
            ];

            yield* client.DeleteSession({ sessionId: deleted.id });

            const told = [];
            for (const follower of followers) {
              told.push(yield* follower.until(goneFrom(deleted.id)));
            }
            return { kept, told, whole: yield* wholeList(client), deleted };
          }),
        );
        const afterRestart = yield* asClient(yield* hostOn(dataFolder), wholeList);

        for (const updates of told) {
          assert.deepStrictEqual(updates.slice(1), [new SessionGone({ sessionId: deleted.id })]);
        }
        for (const listed of [whole, afterRestart]) {
          assert.deepStrictEqual(
            listed.map(({ sessions }) => sessions.map((row) => row.id)),
            [[kept.id]],
          );
        }
      }),
  );

  it.effect(
    'ends the subscriptions of a Client that has the Session open with "not found": the Session\'s own and its settings, after what they told before',
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const client = yield* connected(host);
        const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const session = yield* client.StartSession({ projectId: project.id });
        const records = yield* Queue.unbounded<string>();
        const settings = yield* Queue.unbounded<string>();
        const openRecord = yield* client.OpenSession({ sessionId: session.id }).pipe(
          Stream.runForEach((update) => Queue.offer(records, update._tag)),
          Effect.forkScoped,
        );
        const openSettings = yield* client.OpenSessionSettings({ sessionId: session.id }).pipe(
          Stream.runForEach(() => Queue.offer(settings, "SettingsOfSession")),
          Effect.forkScoped,
        );
        const firstRecord = yield* Queue.take(records);
        const firstSettings = yield* Queue.take(settings);

        yield* client.DeleteSession({ sessionId: session.id });

        const recordExit = yield* Fiber.await(openRecord);
        const settingsExit = yield* Fiber.await(openSettings);
        assert.deepStrictEqual([firstRecord, firstSettings], ["WholeSession", "SettingsOfSession"]);
        for (const exit of [recordExit, settingsExit]) {
          const error = Exit.isFailure(exit)
            ? Option.getOrUndefined(Exit.findErrorOption(exit))
            : undefined;
          assert.strictEqual(error?._tag, "SessionNotFound");
          assert.strictEqual(error?._tag === "SessionNotFound" ? error.sessionId : "", session.id);
        }
      }),
  );

  it.effect(
    "does nothing and reports no error for a Session it does not have, nor for one deleted before, and tells the list nothing of either",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const client = yield* connected(host);
        const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const deleted = yield* client.StartSession({ projectId: project.id });
        const kept = yield* client.StartSession({ projectId: project.id });
        yield* client.DeleteSession({ sessionId: deleted.id });
        const follower = yield* followList(client);

        const deletes = yield* Effect.all([
          Effect.exit(client.DeleteSession({ sessionId: deleted.id })),
          Effect.exit(client.DeleteSession({ sessionId: SessionId.make(randomUUID()) })),
        ]);
        const fence = yield* client.ProjectForFolder({ folder: "/Users/someone/code/fence" });
        const told = yield* follower.until(
          (update) => update._tag === "ProjectAdded" && update.project.id === fence.id,
        );

        assert.isTrue(deletes.every(Exit.isSuccess));
        assert.deepStrictEqual(
          told.slice(1).map((update) => update._tag),
          ["ProjectAdded"],
        );
        assert.deepStrictEqual(
          (yield* wholeList(client)).map(({ sessions }) => sessions.map((row) => row.id)),
          [[kept.id], []],
        );
      }),
  );
});
