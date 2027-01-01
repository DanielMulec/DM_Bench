import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  childTimeoutMillis,
  git,
  plant,
  repo,
  runScript,
  throwawayFolder,
} from "./test-support/working-tree-copies.ts";

const round = (args: ReadonlyArray<string>, options: Parameters<typeof runScript>[2] = {}) =>
  runScript("review-round.py", args, options);

const committed = (folder: string, files: Record<string, string>, message: string) => {
  plant(folder, files);
  git(folder, ["add", "--all"]);
  const run = git(folder, [
    "-c",
    "user.name=Check",
    "-c",
    "user.email=check@example.invalid",
    "commit",
    "--quiet",
    "--message",
    message,
  ]);
  expect(run.status, run.stderr).toBe(0);
};

/** A branch `work` with one commit of its own, and `main`, which went on after the branch left it. */
const repositoryWithABranch = () => {
  const folder = throwawayFolder();
  git(folder, ["init", "--quiet", "--initial-branch=main"]);
  committed(folder, { "a.txt": "one\n" }, "Start");
  git(folder, ["checkout", "--quiet", "-b", "work"]);
  committed(folder, { "a.txt": "zwei – 二\n" }, "Change it\n\nFor a reason.");
  git(folder, ["checkout", "--quiet", "main"]);
  committed(folder, { "b.txt": "elsewhere\n" }, "Go on");
  git(folder, ["checkout", "--quiet", "work"]);
  return folder;
};

describe("preparing a review round", () => {
  it("writes what the branch changed, its commits, the scope and the smells, and names each file", () => {
    const cwd = repositoryWithABranch();
    const notes = throwawayFolder();
    const scope = "# Scope\n\nÄ long line – 二\r\nno end of line";
    plant(notes, { "brief.md": scope, "list.txt": "Mysterious Name\n" });
    const out = join(throwawayFolder(), "round", "1");

    const run = round(
      [
        "prepare",
        "--out",
        out,
        "--base",
        "main",
        "--scope-file",
        join(notes, "brief.md"),
        "--smells",
        join(notes, "list.txt"),
      ],
      { cwd },
    );

    expect(run.status, run.stderr).toBe(0);
    expect(readdirSync(out).toSorted()).toEqual([
      "commits.txt",
      "diff.patch",
      "smells.txt",
      "ticket.md",
    ]);
    const diff = readFileSync(join(out, "diff.patch"), "utf8");
    expect(diff).toContain("-one\n+zwei – 二\n");
    expect(diff).not.toContain("b.txt");
    const commits = readFileSync(join(out, "commits.txt"), "utf8");
    expect(commits).toMatch(/Change it\n\s+\n\s+For a reason\.\n\n a\.txt \| 2 \+-\n/u);
    expect(commits).not.toContain("Go on");
    expect(readFileSync(join(out, "ticket.md"), "utf8")).toBe(scope);
    expect(readFileSync(join(out, "smells.txt"), "utf8")).toBe("Mysterious Name\n");
    expect(run.stdout).toContain(`/ticket.md (${Buffer.byteLength(scope)} bytes)\n`);
    expect(run.stdout.trim().split("\n")).toHaveLength(4);
  });

  it("refuses a branch without a change, unless told to take it", () => {
    const cwd = repositoryWithABranch();
    const out = join(throwawayFolder(), "round");
    const args = ["prepare", "--out", out, "--base", "work"];

    const refused = round(args, { cwd });

    expect(refused.stderr).toContain("HEAD changes nothing since it left work");
    expect(refused.status).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(round([...args, "--allow-empty"], { cwd }).status).toBe(0);
    expect(readFileSync(join(out, "diff.patch"), "utf8")).toBe("");
  });

  it("writes nothing where a ref, or a file it is to copy, is not there or is empty", () => {
    const cwd = repositoryWithABranch();
    const notes = throwawayFolder();
    plant(notes, { "empty.md": "\n" });
    const out = join(throwawayFolder(), "round");

    for (const [args, told] of [
      [["--base", "nowhere"], "nowhere"],
      [["--base", "main", "--head", "nowhere"], "nowhere"],
      [["--base", "--output=x"], "--base"],
      [["--base", "main", "--ticket-file", join(notes, "none.md")], "none.md"],
      [["--base", "main", "--smells", join(notes, "empty.md")], "empty.md is empty"],
    ] as const) {
      const run = round(["prepare", "--out", out, ...args], { cwd });

      expect(run.stderr).toContain(told);
      expect(run.status).not.toBe(0);
      expect(existsSync(out)).toBe(false);
    }
  });
});

/** Runs the script with the replacement of the number told refused, as by a file that is locked. */
const refusingAReplacement = `
import os, runpy, sys
refused = int(sys.argv.pop(1))
replace, asked = os.replace, 0
def replace_unless_refused(source, target):
    global asked
    asked += 1
    if asked == refused:
        raise PermissionError(1, "refused by the test")
    replace(source, target)
os.replace = replace_unless_refused
runpy.run_path(${JSON.stringify(join(repo, "scripts/review-round.py"))}, run_name="__main__")
`;

describe("preparing a round anew", () => {
  it("leaves the round before as it was where one of its files cannot be written", () => {
    const cwd = repositoryWithABranch();
    const out = throwawayFolder();
    plant(out, { "diff.patch": "The round before.\n", "commits.txt/in-the-way": "" });

    const run = round(["prepare", "--out", out, "--base", "main"], { cwd });

    expect(run.stderr).toContain("commits.txt is a folder");
    expect(run.stdout).toBe("");
    expect(run.status).toBe(1);
    expect(readdirSync(out).toSorted()).toEqual(["commits.txt", "diff.patch"]);
    expect(readFileSync(join(out, "diff.patch"), "utf8")).toBe("The round before.\n");
  });

  it("puts back what it had replaced where a later file is refused its place", () => {
    const cwd = repositoryWithABranch();
    const before = { "commits.txt": "Commits before.\n", "diff.patch": "Diff before.\n" };
    const files = ["diff.patch", "commits.txt", "ticket.md"];
    const args = ["--base", "main", "--scope-file", join(cwd, "a.txt")];

    for (const [name, here] of [
      ["a round before", before],
      ["part of one", { "commits.txt": before["commits.txt"] }],
      ["none", {}],
    ] as const) {
      for (const refused of files.keys()) {
        const out = throwawayFolder();
        plant(out, here);

        const run = spawnSync(
          "python3",
          ["-c", refusingAReplacement, String(refused + 1), "prepare", "--out", out, ...args],
          { cwd, encoding: "utf8", timeout: childTimeoutMillis },
        );

        expect(run.stderr, name).toContain("refused by the test");
        expect(run.stdout).toBe("");
        expect(run.status).toBe(1);
        const left = readdirSync(out).map((file) => [file, readFileSync(join(out, file), "utf8")]);
        expect(Object.fromEntries(left), name).toEqual(here);
      }
    }
  });
});

const standards = "## Review\n\n- Finding: `a  b`, „so“ – 二\n\n\tindented\r\nno end of line";
const spec = "## Review\n\nNo issues found.\n";

/** A session's folder, whose reports were written in the order given. */
const sessionWith = (reports: ReadonlyArray<readonly [file: string, content: string]>) => {
  const session = throwawayFolder();
  const artifacts = join(session, "subagent-artifacts");
  mkdirSync(artifacts);
  for (const [at, [file, content]] of reports.entries()) {
    writeFileSync(join(artifacts, file), content);
    utimesSync(join(artifacts, file), 1000 + at, 1000 + at);
  }
  return { artifacts, out: join(session, "reports", "r1.md"), session };
};

const threeRuns = () =>
  sessionWith([
    ["cc-3_reviewer_output.md", "An earlier round.\n"],
    ["bb-2_reviewer_output.md", standards],
    ["aa-1_reviewer_0_output.md", spec],
    ["dd-4_worker_output.md", "Not a review.\n"],
    ["dd-4_spec-parity-reviewer_output.md", "Not one of them.\n"],
    ["bb-2_reviewer_input.md", "The brief.\n"],
  ]);

describe("saving the reports of a review round", () => {
  it("joins the newest two word for word, found beside the running session", () => {
    const { artifacts, out, session } = threeRuns();

    const run = round(["save", "--out", out], { session: join(session, "now.jsonl") });

    expect(run.status, run.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(
      `# Review reports\n\n## bb-2_reviewer_output.md\n\n${standards}\n\n## aa-1_reviewer_0_output.md\n\n${spec}`,
    );
    expect(run.stdout).toContain(join(artifacts, "bb-2_reviewer_output.md"));
    expect(run.stdout).toContain(out);
    expect(readdirSync(join(session, "reports"))).toEqual(["r1.md"]);
  });

  it("joins the runs named, in the order they are named", () => {
    const { artifacts, out, session } = threeRuns();

    const run = round([
      "save",
      "--out",
      out,
      "--artifacts-dir",
      artifacts,
      "--title",
      "Round 1",
      "--run-id",
      "aa-1",
      "--run-id",
      "cc-3",
    ]);
    const headings = readFileSync(out, "utf8").match(/^# .*|^## .*_output\.md$/gmu);

    expect(run.status, run.stderr).toBe(0);
    expect(headings).toEqual([
      "# Round 1",
      "## aa-1_reviewer_0_output.md",
      "## cc-3_reviewer_output.md",
    ]);
    expect(round(["save", "--out", out, "--session-dir", session, "--latest", "1"]).status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(
      `# Review reports\n\n## aa-1_reviewer_0_output.md\n\n${spec}`,
    );
  });

  it("keeps the file it has where a report is missing, empty or not the only one meant", () => {
    const { artifacts, out } = sessionWith([
      ["ab-1_reviewer_output.md", spec],
      ["ab-2_reviewer_output.md", "\n"],
      ["ab-10_reviewer_0_output.md", spec],
      ["ab-10_reviewer_1_output.md", spec],
    ]);
    mkdirSync(join(out, ".."));
    writeFileSync(out, "The round before.\n");
    const nowhere = throwawayFolder();

    for (const [args, told] of [
      [["--artifacts-dir", artifacts, "--run-id", "ab-1", "--run-id", "zz"], "0 reviewer reports"],
      [["--artifacts-dir", artifacts, "--run-id", "ab"], "0 reviewer reports"],
      [["--artifacts-dir", artifacts, "--run-id", "ab-10"], "- ab-10_reviewer_1_output.md"],
      [["--artifacts-dir", artifacts, "--run-id", "ab-2"], "ab-2_reviewer_output.md is empty"],
      [["--artifacts-dir", artifacts, "--latest", "4"], "ab-2_reviewer_output.md is empty"],
      [["--artifacts-dir", nowhere, "--latest", "1"], "no reviewer report"],
      [["--session-dir", nowhere], "no folder"],
      [[], "PI_SESSION_FILE is not set"],
    ] as const) {
      const run = round(["save", "--out", out, ...args]);

      expect(run.stderr).toContain(told);
      expect(run.status).toBe(1);
      expect(readFileSync(out, "utf8")).toBe("The round before.\n");
    }
  });

  it("takes the one report there is where up to two are asked for", () => {
    const { out, session } = sessionWith([["aa-1_reviewer_output.md", spec]]);

    expect(round(["save", "--out", out, "--session-dir", session]).status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(
      `# Review reports\n\n## aa-1_reviewer_output.md\n\n${spec}`,
    );
  });

  it("refuses an empty run id, and fewer than one report", () => {
    const { out, session } = threeRuns();

    for (const args of [
      ["--run-id", ""],
      ["--run-id", " "],
      ["--latest", "0"],
    ]) {
      const run = round(["save", "--out", out, "--session-dir", session, ...args]);

      expect(run.stderr).toContain(`argument ${args[0]}: invalid`);
      expect(run.status).toBe(2);
      expect(existsSync(out)).toBe(false);
    }
  });
});
