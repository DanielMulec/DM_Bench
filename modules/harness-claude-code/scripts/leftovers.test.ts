import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import { Schema } from "effect";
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
import { dirname, join } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import {
  HarnessFiles,
  harnessFilesNow,
  newHarnessFiles,
  newHarnessFilesOf,
  removeNewHarnessFilesOf,
} from "./leftovers.ts";
import { claudeCodesOwnFolder, claudeCodesTemporaryFolder } from "./own-folders.ts";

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
const converse = (folder: string, { plan, says = "" }: { plan?: string; says?: string } = {}) => {
  const id = randomUUID();
  const own = projectFolderName(folder);
  const planFile = plan === undefined ? undefined : join(claudeCodesOwnFolder("plans"), plan);
  const paths = {
    environment: join(claudeCodesOwnFolder("session-env"), id),
    taskList: join(claudeCodesOwnFolder("tasks"), id),
    temporaryState: join(claudeCodesTemporaryFolder(), `cache-break-state-${id}.json`),
    temporaryFiles: join(claudeCodesTemporaryFolder(), own, id),
    conversation: join(claudeCodesOwnFolder("projects"), own, `${id}.jsonl`),
  };
  for (const path of [paths.environment, paths.taskList, paths.temporaryFiles]) {
    mkdirSync(path, { recursive: true });
  }
  mkdirSync(dirname(paths.conversation), { recursive: true });
  writeFileSync(paths.temporaryState, "{}");
  const entries = [
    { type: "queue-operation" },
    { cwd: folder, message: says },
    ...(planFile === undefined ? [] : [{ cwd: "/", attachment: { planFilePath: planFile } }]),
  ];
  writeFileSync(
    paths.conversation,
    `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n{"cwd":"/cut o`,
  );
  if (planFile !== undefined) {
    mkdirSync(dirname(planFile), { recursive: true });
    writeFileSync(planFile, "# A plan\n");
  }
  const { conversation, taskList, ...others } = paths;
  const files = [
    ...Object.values(others),
    ...(planFile === undefined ? [] : [planFile]),
    conversation,
  ];
  return { files, taskList, folders: [dirname(paths.temporaryFiles), dirname(conversation)] };
};

const written = () => read(JSON.stringify(harnessFilesNow()));

describe("what a run left in Claude Code's folders", () => {
  it("is what came after the state was taken", () => {
    converse(join(root, "earlier"));
    const before = written();

    assert.deepStrictEqual(newHarnessFiles(before), []);
    const { files, folders, taskList } = converse(workingFolder, { plan: "a-plan.md" });

    assert.sameMembers(
      [...newHarnessFiles(before)],
      [...files.filter((path) => !folders.includes(dirname(path))), taskList, ...folders],
    );
  });

  it("is told also inside the folders that were there before", () => {
    converse(workingFolder);
    const before = written();
    const { files, taskList } = converse(workingFolder);

    assert.sameMembers([...newHarnessFiles(before)], [...files, taskList]);
  });

  it("belongs to the working folder that its conversation names, and to no other", () => {
    const before = written();
    const own = converse(workingFolder, { plan: "a-plan.md" });
    converse(join(root, "work-of-another"), { plan: "another-plan.md" });
    converse(join(root, "work", "inside"));

    const { files, folders, unattributed } = newHarnessFilesOf(before, workingFolder);

    assert.deepStrictEqual([files, folders], [own.files, own.folders]);
    assert.deepStrictEqual(unattributed, [
      own.taskList,
      join(claudeCodesOwnFolder("plans"), "another-plan.md"),
    ]);
  });

  it("is not of a working folder whose name Claude Code writes alike", () => {
    const alike = join(root, "work", "a");
    const folder = join(root, "work-a");
    const before = written();
    const others = converse(alike);
    const own = converse(folder);

    const { removed, unattributed } = removeNewHarnessFilesOf(before, folder);

    assert.deepStrictEqual(own.folders, others.folders);
    assert.deepStrictEqual(removed, own.files);
    assert.deepStrictEqual(unattributed, [own.taskList]);
    assert.isTrue(others.files.every((path) => existsSync(path)));
  });

  it("holds a plan only where Claude Code's own record names exactly that file", () => {
    const before = written();
    const plans = claudeCodesOwnFolder("plans");
    converse(workingFolder, { plan: "a.md.bak", says: `Look at ${plans}/said.md` });
    for (const name of ["a.md", "said.md"]) {
      writeFileSync(join(plans, name), "# A plan\n");
    }

    const { unattributed } = removeNewHarnessFilesOf(before, workingFolder);

    assert.sameMembers(readdirSync(plans), ["a.md", "said.md"]);
    assert.includeMembers([...unattributed], [join(plans, "a.md"), join(plans, "said.md")]);
  });

  it("stays where nothing tells whose it is, and is named", () => {
    const before = written();
    const { files, folders } = converse(workingFolder);
    const [temporary = "", conversations = ""] = folders;
    const unknown = [join(temporary, randomUUID()), join(conversations, "memory")];
    for (const path of unknown) {
      mkdirSync(join(path, "inside"), { recursive: true });
    }

    const { removed, unattributed } = removeNewHarnessFilesOf(before, workingFolder);

    assert.deepStrictEqual(removed, files);
    assert.includeMembers([...unattributed], unknown);
    assert.isTrue(unknown.every((path) => existsSync(path)));
  });

  it("goes with its folders, once these are empty, and with an empty memory folder", () => {
    const before = written();
    const { files, folders, taskList } = converse(workingFolder);
    const [temporary = "", conversations = ""] = folders;
    const memory = join(conversations, "memory");
    mkdirSync(memory);

    const { removed } = removeNewHarnessFilesOf(before, workingFolder);

    assert.deepStrictEqual(removed, [...files, temporary, memory, conversations]);
    assert.deepStrictEqual(newHarnessFiles(before), [taskList]);
  });

  it("is found once the working folder is gone, also by a name through a link", () => {
    const before = written();
    const { files } = converse(workingFolder);
    rmSync(workingFolder, { recursive: true });

    assert.deepStrictEqual(newHarnessFilesOf(before, workingFolder).files, files);
    assert.deepStrictEqual(newHarnessFilesOf(before, `${workingFolder}/x/../`).files, files);
  });

  it("holds nothing that was there before, also of the same working folder", () => {
    const earlier = converse(workingFolder);
    const before = written();
    const { files } = converse(workingFolder);

    const { removed } = removeNewHarnessFilesOf(before, workingFolder);

    assert.deepStrictEqual(removed, files);
    assert.isTrue(earlier.files.every((path) => existsSync(path)));
  });

  it("leaves what came of an earlier conversation that went on since", () => {
    const earlier = converse(workingFolder);
    const [environment = ""] = earlier.files;
    rmSync(environment, { recursive: true });
    const before = written();
    mkdirSync(environment);

    const { removed } = removeNewHarnessFilesOf(before, workingFolder);

    assert.deepStrictEqual(removed, []);
    assert.isTrue(existsSync(environment));
  });

  it("goes also where another conversation's file is gone by the time it is read", () => {
    const before = written();
    const { files, folders } = converse(workingFolder);
    const [temporary = "", conversations = ""] = folders;
    symlinkSync(join(root, "gone"), join(conversations, `${randomUUID()}.jsonl`));

    assert.deepStrictEqual(removeNewHarnessFilesOf(before, workingFolder).removed, [
      ...files,
      temporary,
    ]);
  });

  it("goes also where the folder of another working folder cannot be read", () => {
    const [unreadable = ""] = converse(join(root, "another")).folders.slice(-1);
    const before = written();
    const { files, folders } = converse(workingFolder);
    chmodSync(unreadable, 0o000);

    try {
      assert.deepStrictEqual(removeNewHarnessFilesOf(before, workingFolder).removed, [
        ...files,
        ...folders,
      ]);
    } finally {
      chmodSync(unreadable, 0o700);
    }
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
