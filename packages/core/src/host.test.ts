import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Exit, FileSystem, Layer, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Headers } from "effect/http";
import { RpcClient, RpcMiddleware, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { SqlClient } from "effect/sql";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { coreMigrations, databaseFileName, startHost } from "./host.ts";
import type { HostOptions, RunningHost } from "./host.ts";
import {
  Access,
  accessHeader,
  accessProtocolPrefix,
  connectionVersion,
  HarnessDeclarations,
  HostRpcs,
  OtherKind,
  SessionId,
  SessionItemId,
  SessionSettings,
  SettingsOfSession,
  versionProtocol,
} from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-host-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, options: Partial<HostOptions> = {}) =>
  startHost({ dataFolder, port: 0, access, modules: [], ...options });

// A Client that connects, does its work and disconnects. The connection's pings and its time
// limits run on real time, as they do in the Window, so that moving the test clock on does
// not time the connection out.
const asClient = <A, E>(host: RunningHost, use: (client: HostClient) => Effect.Effect<A, E>) =>
  Effect.scoped(Effect.flatMap(TestClock.withLive(connectToHost({ url: host.url, access })), use));

// A Client that opens the connection with valid access, offering the given versions, and
// then sends its requests with the access it is given.
const clientSendingAccess = (
  host: RunningHost,
  requestAccess: string,
  versions: ReadonlyArray<string> = [versionProtocol(connectionVersion)],
) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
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
    return yield* RpcClient.make(HostRpcs).pipe(Effect.provideContext(services));
  });

// Opens a bare WebSocket and reports how the Host closes it.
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

const nonLoopbackAddresses = Object.values(networkInterfaces())
  .flat()
  .filter((entry) => entry !== undefined && !entry.internal && entry.family === "IPv4")
  .map((entry) => entry?.address ?? "");

// The list of migrations of a newer DM Bench, one step longer than this one's.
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
        const listed = yield* asClient(restarted, (client) => client.ListProjects());

        assert.strictEqual(session.projectId, project.id);
        assert.strictEqual(session.newestChange, 0);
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
          (client) => Effect.exit(client.ListProjects()),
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
            yield* Effect.flip(refusing.ListProjects()),
            yield* accepting.ListProjects(),
          ] as const;
        }),
      );

      assert.strictEqual(refused._tag, "AccessRefused");
      assert.deepStrictEqual(accepted, []);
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
    "refuses a Client of connection version 1, which knew no Host id and no Session dates",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.1",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.include(close.reason, `connection version ${connectionVersion}`);
      }),
  );

  it.effect("refuses a Client of connection version 5, which could not stop a Turn", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const close = yield* closeOfBareSocket(host.url, [
        "dm-bench.5",
        `${accessProtocolPrefix}${Redacted.value(access)}`,
      ]);

      assert.strictEqual(close.code, 4001);
      assert.include(
        close.reason,
        `connection version ${connectionVersion} and the Client offered dm-bench.5`,
      );
    }),
  );

  it.effect(
    "refuses a Client of connection version 6, which could not answer a Harness Request",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.6",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.include(
          close.reason,
          `connection version ${connectionVersion} and the Client offered dm-bench.6`,
        );
      }),
  );

  it.effect(
    "refuses a Client of connection version 7, which knew nothing of what stopped a Turn",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.7",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.include(
          close.reason,
          `connection version ${connectionVersion} and the Client offered dm-bench.7`,
        );
      }),
  );

  it.effect(
    "refuses a Client of connection version 8, which could not set what a Session is set to",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.8",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.include(
          close.reason,
          `connection version ${connectionVersion} and the Client offered dm-bench.8`,
        );
      }),
  );

  it.effect(
    "refuses a Client of connection version 10, which knew no Harness Option and no pick",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.10",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.include(
          close.reason,
          `connection version ${connectionVersion} and the Client offered dm-bench.10`,
        );
      }),
  );

  it.effect(
    "refuses a Client of connection version 11, which knew no Capability and sent no message into a running Turn",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);

        const close = yield* closeOfBareSocket(host.url, [
          "dm-bench.11",
          `${accessProtocolPrefix}${Redacted.value(access)}`,
        ]);

        assert.strictEqual(close.code, 4001);
        assert.strictEqual(connectionVersion, 12);
        assert.include(
          close.reason,
          `connection version ${connectionVersion} and the Client offered dm-bench.11`,
        );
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
          (client) => client.ListProjects(),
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

      assert.deepStrictEqual(yield* asClient(host, (client) => client.ListProjects()), []);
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
      const listed = yield* asClient(newer, (client) => client.ListProjects());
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
    "dates a new Session by its Host's clock and keeps the dates rising, also within one millisecond",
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
            return { later, listed: yield* client.ListProjects() };
          }),
        );
        const started = [...sameInstant, later].map((session) => session.changedAt);

        assert.deepStrictEqual(
          started.map((date) => DateTime.toEpochMillis(date)),
          [0, 1, 2, 3_600_000],
        );
        assert.deepStrictEqual(
          listed.flatMap((entry) => entry.sessions.map((session) => session.changedAt)),
          started,
        );
      }),
  );

  it.effect(
    "keeps the order of the Sessions a DM Bench without Session dates started: the last started changed last",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [app, site] = yield* Effect.scoped(
          Effect.flatMap(hostOn(dataFolder, { migrations: coreMigrations.slice(0, 1) }), (host) =>
            asClient(host, (client) =>
              Effect.all([
                client.ProjectForFolder({ folder: "/Users/someone/code/app" }),
                client.ProjectForFolder({ folder: "/Users/someone/code/site" }),
              ]),
            ),
          ),
        );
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

        const listed = yield* asClient(yield* hostOn(dataFolder), (client) =>
          client.ListProjects(),
        );
        const byDate: ReadonlyArray<string> = listed
          .flatMap((entry) => entry.sessions)
          .toSorted(
            (a, b) => DateTime.toEpochMillis(a.changedAt) - DateTime.toEpochMillis(b.changedAt),
          )
          .map((session) => session.id);

        assert.deepStrictEqual(
          byDate,
          started.map(([id]) => id),
        );
      }),
  );

  it.effect(
    "starts with no Harness Adapter: it says so, opens a Session, and refuses a message with the reason",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder, { modules: [] });

        const { described, opened, refused, reopened } = yield* asClient(host, (client) =>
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
            return {
              described: yield* client.DescribeHost(),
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
});

// What the Session is set to, as the first update of its own stream tells it.
const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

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
        const [, older] = yield* Effect.scoped(
          Effect.flatMap(
            hostOn(dataFolder, { migrations: coreMigrations.slice(0, 6) }),
            projectAndTwoSessions,
          ),
        );

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          settingsOf(client, SessionId.make(older ?? "")),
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
        const [, older] = yield* Effect.scoped(
          Effect.flatMap(
            hostOn(dataFolder, { migrations: coreMigrations.slice(0, 7) }),
            projectAndTwoSessions,
          ),
        );

        const opened = yield* asClient(yield* hostOn(dataFolder), (client) =>
          settingsOf(client, SessionId.make(older ?? "")),
        );

        assert.deepStrictEqual(opened.settings.picks, {});
        assert.include(tablesIn(dataFolder), "harness_option_picks");
      }),
  );
});
