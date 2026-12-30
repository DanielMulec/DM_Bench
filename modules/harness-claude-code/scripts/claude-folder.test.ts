import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  claudeCodesOwnFolder,
  conversationsFolderOf,
  throwawayWorkingFolder,
} from "./claude-folder.ts";

/** A throwaway folder that `CLAUDE_CONFIG_DIR` names until the test ends. */
const claudeFolderOfItsOwn = Effect.acquireRelease(
  Effect.sync(() => {
    const before = process.env["CLAUDE_CONFIG_DIR"];
    const folder = mkdtempSync(join(tmpdir(), "dm-bench-claude-folder-test-"));
    process.env["CLAUDE_CONFIG_DIR"] = folder;
    return { before, folder };
  }),
  ({ before, folder }) =>
    Effect.sync(() => {
      if (before === undefined) {
        delete process.env["CLAUDE_CONFIG_DIR"];
      } else {
        process.env["CLAUDE_CONFIG_DIR"] = before;
      }
      rmSync(folder, { recursive: true, force: true });
    }),
);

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
});
