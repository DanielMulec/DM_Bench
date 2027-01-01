import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

import { conversationsFolderOf, throwawayWorkingFolder } from "./claude-folder.ts";
import { claudeCodesOwnFolder, claudeCodesTemporaryFolder } from "./own-folders.ts";

/** Has the variable name `folder` until the test ends. */
const names = (variable: "CLAUDE_CODE_TMPDIR" | "CLAUDE_CONFIG_DIR", folder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env[variable];
      process.env[variable] = folder;
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        if (before === undefined) {
          delete process.env[variable];
        } else {
          process.env[variable] = before;
        }
      }),
  );

const configDirNames = (folder: string) => names("CLAUDE_CONFIG_DIR", folder);

/** A throwaway folder that both of Claude Code's variables name until the test ends. */
const claudeFolderOfItsOwn = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-claude-folder-test-"))),
  (folder) =>
    Effect.sync(() => {
      rmSync(folder, { recursive: true, force: true });
    }),
).pipe(
  Effect.tap(configDirNames),
  Effect.tap((folder) => names("CLAUDE_CODE_TMPDIR", folder)),
);

const environmentOf = (id: string) => join(claudeCodesOwnFolder("session-env"), id);

/** Has Claude Code's file of a conversation it holds in `workingFolder`, and its environment. */
const converse = (workingFolder: string, startedIn = realpathSync(workingFolder)) => {
  const id = randomUUID();
  const conversations = conversationsFolderOf(workingFolder);
  mkdirSync(conversations, { recursive: true });
  mkdirSync(environmentOf(id), { recursive: true });
  writeFileSync(join(conversations, `${id}.jsonl`), `{}\n${JSON.stringify({ cwd: startedIn })}\n`);
  return { id, conversations };
};

describe("a live check's working folder", () => {
  it.effect(
    "goes with the conversations Claude Code kept of it, and leaves those of every other folder",
    () =>
      Effect.gen(function* () {
        yield* claudeFolderOfItsOwn;
        const others = join(claudeCodesOwnFolder("projects"), "-Users-someone-code-app");
        mkdirSync(others, { recursive: true });

        const { conversations, workingFolder } = yield* Effect.scoped(
          Effect.gen(function* () {
            const workingFolder = yield* throwawayWorkingFolder();
            const { conversations } = converse(workingFolder);
            return { conversations, workingFolder };
          }),
        );

        assert.match(conversations, /projects\/.*-dm-bench-live-work-[^/]+$/u);
        assert.deepStrictEqual(
          [workingFolder, conversations, others].map((folder) => existsSync(folder)),
          [false, false, true],
        );
      }),
  );

  it.effect("goes with its conversations' temporary files, and leaves what tells no folder", () =>
    Effect.gen(function* () {
      yield* claudeFolderOfItsOwn;
      const [withTemporaryFilesAlone, anothers] = [randomUUID(), randomUUID()];
      for (const id of [withTemporaryFilesAlone, anothers]) {
        mkdirSync(environmentOf(id), { recursive: true });
      }

      const files = yield* Effect.scoped(
        Effect.gen(function* () {
          const { conversations, id } = converse(yield* throwawayWorkingFolder());
          const files = join(claudeCodesTemporaryFolder(), basename(conversations));
          mkdirSync(join(files, id, "tasks"), { recursive: true });
          mkdirSync(join(files, withTemporaryFilesAlone, "tasks"), { recursive: true });
          return files;
        }),
      );

      assert.deepStrictEqual(readdirSync(files), [withTemporaryFilesAlone]);
      assert.sameMembers(readdirSync(claudeCodesOwnFolder("session-env")), [
        withTemporaryFilesAlone,
        anothers,
      ]);
    }),
  );

  it.effect("leaves a conversation of another folder that Claude Code names alike", () =>
    Effect.gen(function* () {
      yield* claudeFolderOfItsOwn;

      const { conversations, other } = yield* Effect.scoped(
        Effect.gen(function* () {
          const workingFolder = yield* throwawayWorkingFolder();
          converse(workingFolder);
          const other = converse(
            workingFolder,
            realpathSync(workingFolder).replace("-live-", "/live/"),
          );
          return { conversations: other.conversations, other: other.id };
        }),
      );

      assert.deepStrictEqual(readdirSync(conversations), [`${other}.jsonl`]);
      assert.deepStrictEqual(readdirSync(claudeCodesOwnFolder("session-env")), [other]);
    }),
  );

  it.effect("goes also where a conversation is gone already, and where one removal fails", () =>
    Effect.gen(function* () {
      yield* claudeFolderOfItsOwn;
      const environments = claudeCodesOwnFolder("session-env");
      const left: Array<string> = [];

      const ended = yield* Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const workingFolder = yield* throwawayWorkingFolder();
            const { conversations } = converse(workingFolder);
            symlinkSync(join(workingFolder, "gone"), join(conversations, `${randomUUID()}.jsonl`));
            left.push(workingFolder);
            chmodSync(environments, 0o500);
          }),
        ),
      );
      chmodSync(environments, 0o700);
      const conversations = readdirSync(claudeCodesOwnFolder("projects")).flatMap((name) =>
        readdirSync(join(claudeCodesOwnFolder("projects"), name)),
      );

      assert.match(Exit.isFailure(ended) ? Cause.pretty(ended.cause) : "", /EACCES|EPERM/u);
      assert.isFalse(existsSync(left[0] ?? ""));
      assert.lengthOf(conversations, 1);
      assert.lengthOf(readdirSync(environments), 1);
    }),
  );

  it.effect("leaves every environment and temporary file where it kept no conversation", () =>
    Effect.gen(function* () {
      yield* claudeFolderOfItsOwn;
      const environment = join(claudeCodesOwnFolder("session-env"), randomUUID());
      const files = join(claudeCodesTemporaryFolder(), "-Users-someone-code-app");
      mkdirSync(environment, { recursive: true });
      mkdirSync(files, { recursive: true });

      yield* Effect.scoped(throwawayWorkingFolder());

      assert.isTrue(existsSync(environment));
      assert.isTrue(existsSync(files));
    }),
  );

  it.effect("is not made while CLAUDE_CONFIG_DIR names a relative path", () =>
    Effect.gen(function* () {
      const prefix = `dm-bench-relative-config-test-${randomUUID()}-`;
      yield* configDirNames("../claude-config");

      const made = yield* Effect.exit(Effect.scoped(throwawayWorkingFolder(prefix)));

      assert.isTrue(Exit.isFailure(made));
      assert.match(
        Exit.isFailure(made) ? Cause.pretty(made.cause) : "",
        /CLAUDE_CONFIG_DIR names no absolute path: "\.\.\/claude-config"/u,
      );
      assert.deepStrictEqual(
        readdirSync(tmpdir()).filter((entry) => entry.startsWith(prefix)),
        [],
      );
    }),
  );

  it.effect("is looked for in the home folder's .claude while CLAUDE_CONFIG_DIR is empty", () =>
    Effect.gen(function* () {
      yield* configDirNames("");

      assert.strictEqual(claudeCodesOwnFolder("projects"), join(homedir(), ".claude", "projects"));
    }),
  );
});
