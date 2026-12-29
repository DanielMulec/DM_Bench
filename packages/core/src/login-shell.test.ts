/** A small script stands in for the login shell; the user's own shell never runs. */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { AdapterHost, HarnessAdapter, HarnessReport } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { HostModule, LoginShell } from "./host.ts";
import { SessionItemId } from "./shapes.ts";
import type { SessionId } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-core-login-shell-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const keptPath = Effect.acquireRelease(
  Effect.sync(() => process.env["PATH"]),
  (path) =>
    Effect.sync(() => {
      process.env["PATH"] = path;
    }),
);

const linesOf = (file: string): ReadonlyArray<string> =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

/** A shell whose later runs wait for `release` and answer with `fresh` first on the `PATH`. */
const standInShell = (folder: string) => {
  const runs = join(folder, "shell-runs");
  const release = join(folder, "release");
  const fresh = join(folder, "fresh");
  const program = join(folder, "shell");
  writeFileSync(
    program,
    `#!/bin/sh
echo run >> '${runs}'
if [ "$(/usr/bin/wc -l < '${runs}')" -gt 1 ]; then
  while [ ! -e '${release}' ]; do /bin/sleep 0.02; done
  PATH='${fresh}':"$PATH"; export PATH
fi
eval "$2"
`,
    { mode: 0o755 },
  );
  const loginShell: LoginShell = { program, fallbackFolders: [] };
  return {
    loginShell,
    fresh,
    runs: () => linesOf(runs).length,
    release: () => writeFileSync(release, ""),
  };
};

const ended = (reason: "completed" | "interrupted"): HarnessReport => ({
  _tag: "TurnEnded",
  reason,
  message: null,
  stopReason: null,
  usage: null,
});

/**
 * A Harness Adapter whose every Turn takes the Host's environment mark as a lookup would, waits
 * for `lookedUp`, then asks for a refresh since that mark and notes the `PATH` it then sees.
 */
const refreshingHarness = (lookedUp: Deferred.Deferred<void>) => {
  const marked: Array<number> = [];
  const seen: Array<string | undefined> = [];
  const adapter = (host: AdapterHost): HarnessAdapter => ({
    name: "A Harness found only after a refresh",
    capabilities: [],
    installCommand: "install it",
    signInCommand: "sign it in",
    conversationRetentionSetting: "keepFor",
    permissionModes: ["askForApproval", "fullAccess"],
    plan: false,
    askDeclarations: () => Effect.succeed(null),
    runTurn: (start, inputs) => ({
      takesTurn: () => Effect.succeed(true),
      reports: Stream.merge(
        Stream.fromEffect(
          Effect.gen(function* () {
            const mark = host.environmentMark();
            marked.push(mark.capturesBegun);
            yield* Deferred.await(lookedUp);
            yield* host.refreshEnvironment(mark);
            seen.push(process.env["PATH"]);
            return ended("completed");
          }),
        ).pipe(
          Stream.prepend<HarnessReport>([
            { _tag: "MessageTaken", id: start.message.id, rawId: null },
          ]),
        ),
        inputs.pipe(
          Stream.filter((input) => input._tag === "StopTurn"),
          Stream.map(() => ended("interrupted")),
        ),
      ).pipe(Stream.takeUntil((report) => report._tag === "TurnEnded")),
    }),
  });
  return {
    module: { id: "refreshing", harnessAdapter: adapter } satisfies HostModule,
    marked,
    seen,
  };
};

const hostWith = (folder: string, modules: ReadonlyArray<HostModule>, loginShell?: LoginShell) =>
  Effect.gen(function* () {
    const host = yield* startHost({
      dataFolder: join(folder, "data"),
      port: 0,
      access,
      modules,
      ...(loginShell === undefined ? null : { loginShell }),
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  });

const sessionIn = (client: HostClient, folder: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder: join(folder, "project") });
    return (yield* client.StartSession({ projectId: project.id })).id;
  });

const send = (client: HostClient, sessionId: SessionId) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text: "Hello" });

const endOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
    (opened) => Option.getOrThrow(opened).turns[0]?.end ?? null,
  );

const until = Effect.fnUntraced(function* (client: HostClient, holds: () => boolean) {
  for (let asked = 0; !holds(); asked += 1) {
    if (asked > 20_000) {
      return yield* Effect.die(new Error("What the test waits for did not come."));
    }
    yield* client.DescribeHost();
  }
});

const untilEnded = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; ; asked += 1) {
    const end = yield* endOf(client, sessionId);
    if (end !== null) {
      return end;
    }
    if (asked > 20_000) {
      return yield* Effect.die(new Error("The Turn did not end."));
    }
  }
});

describe("the login shell's capture at the Host", () => {
  it.effect(
    "two lookups from before any refresh share one fresh capture, also when the Turn of one is stopped while it runs",
    () =>
      Effect.gen(function* () {
        yield* keptPath;
        const folder = yield* throwawayFolder;
        mkdirSync(join(folder, "project"));
        const shell = standInShell(folder);
        const lookedUp = yield* Deferred.make<void>();
        const harness = refreshingHarness(lookedUp);
        const client = yield* hostWith(folder, [harness.module], shell.loginShell);
        yield* until(client, () => shell.runs() === 1);
        const stopped = yield* sessionIn(client, folder);
        const goesOn = yield* sessionIn(client, folder);
        yield* send(client, stopped);
        yield* send(client, goesOn);
        yield* until(client, () => harness.marked.length === 2);

        yield* Deferred.succeed(lookedUp, undefined);
        yield* until(client, () => shell.runs() === 2);
        yield* client.StopTurn({ sessionId: stopped });
        const stoppedEnd = yield* untilEnded(client, stopped);
        shell.release();
        const goneOnEnd = yield* untilEnded(client, goesOn);

        assert.deepStrictEqual(harness.marked, [1, 1]);
        assert.strictEqual(stoppedEnd.reason, "interrupted");
        assert.strictEqual(goneOnEnd.reason, "completed");
        assert.lengthOf(harness.seen, 1);
        assert.isTrue(harness.seen[0]?.startsWith(`${shell.fresh}:`));
        assert.strictEqual(shell.runs(), 2);
      }),
  );

  it.effect("a Host refused for its access asks no shell", () =>
    Effect.gen(function* () {
      const folder = yield* throwawayFolder;
      const shell = standInShell(folder);

      const started = yield* Effect.exit(
        startHost({
          dataFolder: join(folder, "data"),
          port: 0,
          access: Redacted.make("not base64url!"),
          modules: [],
          loginShell: shell.loginShell,
        }),
      );

      assert.isTrue(Exit.isFailure(started));
      assert.strictEqual(shell.runs(), 0);
    }),
  );

  it.effect(
    "a Module whose Harness Adapter fails as it is made leaves the Slot empty, and the Host answers",
    () =>
      Effect.gen(function* () {
        const folder = yield* throwawayFolder;
        const failing: HostModule = {
          id: "failing",
          harnessAdapter: () => {
            throw new Error("A fault of the Module's own.");
          },
        };

        const client = yield* hostWith(folder, [failing]);
        const described = yield* client.DescribeHost();

        assert.isNull(described.harness);
      }),
  );
});
