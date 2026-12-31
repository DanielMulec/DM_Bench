import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import { claudeCodesOwnFolder, claudeCodesTemporaryFolder } from "./claude-folder.ts";
import { HarnessFiles, harnessFilesNow, newHarnessFiles, newHarnessFilesOf } from "./leftovers.ts";

const read = Schema.decodeUnknownSync(Schema.fromJsonString(HarnessFiles));

const variables = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_TMPDIR"] as const;

let root = "";
let workingFolder = "";
let kept: ReadonlyArray<string | undefined> = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dm-bench-leftovers-test-")));
  workingFolder = join(root, "work");
  mkdirSync(workingFolder);
  kept = variables.map((variable) => process.env[variable]);
  for (const variable of variables) {
    process.env[variable] = join(root, "claude");
  }
});

afterEach(() => {
  variables.forEach((variable, index) => {
    const before = kept[index];
    if (before === undefined) {
      delete process.env[variable];
    } else {
      process.env[variable] = before;
    }
  });
  rmSync(root, { recursive: true, force: true });
});

/** What Claude Code leaves of one conversation in `folder`, with a plan where one is named. */
const converse = (folder: string, plan?: string) => {
  const id = randomUUID();
  const own = projectFolderName(folder);
  const paths = {
    environment: join(claudeCodesOwnFolder("session-env"), id),
    taskList: join(claudeCodesOwnFolder("tasks"), id),
    temporaryState: join(claudeCodesTemporaryFolder(), `cache-break-state-${id}.json`),
    ...(plan === undefined ? null : { plan: join(claudeCodesOwnFolder("plans"), plan) }),
    temporaryFiles: join(claudeCodesTemporaryFolder(), own),
    conversations: join(claudeCodesOwnFolder("projects"), own),
  };
  for (const path of [paths.environment, paths.taskList, join(paths.temporaryFiles, id)]) {
    mkdirSync(path, { recursive: true });
  }
  mkdirSync(paths.conversations, { recursive: true });
  writeFileSync(paths.temporaryState, "{}");
  writeFileSync(join(paths.conversations, `${id}.jsonl`), JSON.stringify({ plan: paths.plan }));
  if (paths.plan !== undefined) {
    mkdirSync(dirname(paths.plan), { recursive: true });
    writeFileSync(paths.plan, "# A plan\n");
  }
  return Object.values(paths);
};

const written = () => read(JSON.stringify(harnessFilesNow()));

describe("what a run left in Claude Code's folders", () => {
  it("is what came after the state was taken", () => {
    converse(join(root, "earlier"));
    const before = written();

    assert.deepStrictEqual(newHarnessFiles(before), []);
    const added = converse(workingFolder, "a-plan.md");

    assert.sameMembers([...newHarnessFiles(before)], added);
  });

  it("belongs to the working folder by name, conversation id or plan, and to no other", () => {
    const before = written();
    const own = converse(workingFolder, "a-plan.md");
    converse(join(root, "work-of-another"), "another-plan.md");
    converse(join(root, "work", "inside"));

    assert.deepStrictEqual(newHarnessFilesOf(before, workingFolder), own);
  });

  it("is found once the working folder is gone, also by a name through a link", () => {
    const before = written();
    const own = converse(workingFolder);
    rmSync(workingFolder, { recursive: true });

    assert.deepStrictEqual(newHarnessFilesOf(before, workingFolder), own);
    assert.deepStrictEqual(newHarnessFilesOf(before, `${workingFolder}/x/../`), own);
  });

  it("holds nothing that was there before, also of the same working folder", () => {
    const [environmentBefore = ""] = converse(workingFolder);
    const before = written();
    const added = converse(workingFolder);

    const own = newHarnessFilesOf(before, workingFolder);

    assert.notInclude(own, environmentBefore);
    assert.deepStrictEqual(own, added.slice(0, 3));
  });

  it.each(["", "work", "/", "//", "/tmp/..", homedir(), dirname(homedir())])(
    "is not looked for by %j, which names no working folder",
    (named) => {
      const before = written();
      converse(workingFolder);

      assert.throws(() => newHarnessFilesOf(before, named), /The working folder is/u);
    },
  );

  it("is not told from a state of other folders, or one of another shape", () => {
    assert.throws(() => newHarnessFiles({ "/elsewhere": [] }), /says nothing of/u);
    assert.throws(() => read('{"/elsewhere":"a"}'));
  });
});
