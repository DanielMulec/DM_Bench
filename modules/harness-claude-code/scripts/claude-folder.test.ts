import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  claudeCodesOwnFolder,
  claudeCodesTemporaryFolder,
  conversationsFolderOf,
  throwawayWorkingFolder,
} from "./claude-folder.ts";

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
            const conversations = conversationsFolderOf(workingFolder);
            mkdirSync(conversations);
            writeFileSync(join(conversations, "a-conversation.jsonl"), "{}\n");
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

  it.effect(
    "goes with its temporary files and what was kept of its conversations' environments",
    () =>
      Effect.gen(function* () {
        yield* claudeFolderOfItsOwn;
        const [withAConversation, withTemporaryFilesAlone, anothers] = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ];
        const anothersFiles = join(claudeCodesTemporaryFolder(), "-Users-someone-code-app");
        mkdirSync(join(anothersFiles, anothers), { recursive: true });
        for (const id of [withAConversation, withTemporaryFilesAlone, anothers]) {
          mkdirSync(environmentOf(id), { recursive: true });
        }

        const temporaryFiles = yield* Effect.scoped(
          Effect.gen(function* () {
            const conversations = conversationsFolderOf(yield* throwawayWorkingFolder());
            const files = join(claudeCodesTemporaryFolder(), basename(conversations));
            mkdirSync(conversations, { recursive: true });
            writeFileSync(join(conversations, `${withAConversation}.jsonl`), "{}\n");
            mkdirSync(join(files, withTemporaryFilesAlone, "tasks"), { recursive: true });
            return files;
          }),
        );

        assert.isFalse(existsSync(temporaryFiles));
        assert.deepStrictEqual(readdirSync(claudeCodesOwnFolder("session-env")), [anothers]);
        assert.isTrue(existsSync(join(anothersFiles, anothers)));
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
