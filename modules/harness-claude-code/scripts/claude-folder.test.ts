import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  claudeCodesOwnFolder,
  conversationsFolderOf,
  throwawayWorkingFolder,
} from "./claude-folder.ts";

/** Has `CLAUDE_CONFIG_DIR` name `folder` until the test ends. */
const configDirNames = (folder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env["CLAUDE_CONFIG_DIR"];
      process.env["CLAUDE_CONFIG_DIR"] = folder;
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        if (before === undefined) {
          delete process.env["CLAUDE_CONFIG_DIR"];
        } else {
          process.env["CLAUDE_CONFIG_DIR"] = before;
        }
      }),
  );

/** A throwaway folder that `CLAUDE_CONFIG_DIR` names until the test ends. */
const claudeFolderOfItsOwn = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-claude-folder-test-"))),
  (folder) =>
    Effect.sync(() => {
      rmSync(folder, { recursive: true, force: true });
    }),
).pipe(Effect.flatMap(configDirNames));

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
