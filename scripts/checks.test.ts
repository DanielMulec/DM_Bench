/**
 * The mechanical checks checking themselves: each test plants a violation in a throwaway
 * copy of this working tree and runs the real check on it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { harnessNames } from "@dm-bench/lint-rules/harness-names";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

const repo = join(import.meta.dirname, "..");
const copies: Array<string> = [];

afterEach(() => {
  for (const copy of copies.splice(0)) {
    rmSync(copy, { recursive: true, force: true });
  }
});

// The tracked and the new files of this working tree, in a throwaway folder.
const filesOfWorkingTree = (): string => {
  const copy = mkdtempSync(join(tmpdir(), "dm-bench-checks-"));
  copies.push(copy);
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd: repo,
      encoding: "utf8",
    },
  )
    .split("\0")
    .filter((file) => file.length > 0 && existsSync(join(repo, file)));
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(repo, file), join(copy, file));
  }
  return copy;
};

// The same, with this working tree's installed packages linked in. Only for checks that
// read them: anything run through pnpm in such a copy would install into the linked
// packages of this working tree.
const copyOfWorkingTree = (): string => {
  const copy = filesOfWorkingTree();
  symlinkSync(join(repo, "node_modules"), join(copy, "node_modules"));
  for (const group of ["packages", "modules", "programs"]) {
    const groupFolder = join(repo, group);
    for (const name of existsSync(groupFolder) ? readdirSync(groupFolder) : []) {
      const installed = join(groupFolder, name, "node_modules");
      if (existsSync(installed)) {
        symlinkSync(installed, join(copy, group, name, "node_modules"));
      }
    }
  }
  return copy;
};

const plant = (copy: string, files: Record<string, string>) => {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    writeFileSync(join(copy, file), content);
  }
};

// Two Modules, alpha and beta, where alpha can reach beta by its name.
const twoModules = (copy: string) => {
  plant(copy, {
    "modules/alpha/package.json": JSON.stringify({
      name: "@dm-bench/alpha",
      type: "module",
      exports: { "./index": "./src/index.ts" },
    }),
    "modules/alpha/src/index.ts": 'export const alpha = "alpha";\n',
    "modules/beta/package.json": JSON.stringify({
      name: "@dm-bench/beta",
      type: "module",
      exports: { "./index": "./src/index.ts" },
    }),
    "modules/beta/src/index.ts": 'export const beta = "beta";\n',
  });
  mkdirSync(join(copy, "modules/alpha/node_modules/@dm-bench"), { recursive: true });
  symlinkSync(join(copy, "modules/beta"), join(copy, "modules/alpha/node_modules/@dm-bench/beta"));
};

// A program package whose registering list can reach the Module alpha by its name.
const programWithModules = (copy: string) => {
  plant(copy, {
    "programs/probe/package.json": JSON.stringify({
      name: "@dm-bench/probe-program",
      type: "module",
      exports: { "./main": "./src/main.ts" },
    }),
    "programs/probe/src/modules.ts":
      'import { alpha } from "@dm-bench/alpha/index";\nexport const modules = [alpha];\n',
    "programs/probe/src/main.ts":
      'import { modules } from "./modules.ts";\nexport const main = modules;\n',
  });
  mkdirSync(join(copy, "programs/probe/node_modules/@dm-bench"), { recursive: true });
  symlinkSync(
    join(copy, "modules/alpha"),
    join(copy, "programs/probe/node_modules/@dm-bench/alpha"),
  );
};

const importCheck = (copy: string, env: Record<string, string> = {}) => {
  const run = spawnSync(process.execPath, ["scripts/check-imports.ts"], {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the import check", { timeout: 60_000 }, () => {
  it("passes this working tree, with two Modules that a program's registering list imports", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    programWithModules(copy);

    const { output, status } = importCheck(copy);

    expect(output).toContain("no import rule broken");
    expect(status).toBe(0);
  });

  it("fails an import from one Module into another", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    plant(copy, {
      "modules/alpha/src/index.ts":
        'import { beta } from "@dm-bench/beta/index";\nexport const alpha = beta;\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("module-imports-no-module");
    expect(status).not.toBe(0);
  });

  it("fails an import of a Module anywhere but a program's registering list", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    programWithModules(copy);
    plant(copy, {
      "programs/probe/src/main.ts":
        'import { alpha } from "@dm-bench/alpha/index";\nexport const main = alpha;\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("only-registering-lists-import-modules");
    expect(status).not.toBe(0);
  });

  it("fails an import from a Module into a program package", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    programWithModules(copy);
    plant(copy, {
      "modules/beta/src/index.ts": 'export { main } from "../../../programs/probe/src/main.ts";\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("modules-import-no-program");
    expect(status).not.toBe(0);
  });

  it("fails an import past a package's listed entry points, by name, by path and from a script", () => {
    const byName = copyOfWorkingTree();
    plant(byName, {
      "programs/host/src/deep.ts": 'export { Projects } from "@dm-bench/core/src/projects.ts";\n',
    });
    const byPath = copyOfWorkingTree();
    plant(byPath, {
      "programs/host/src/deep.ts":
        'export { Projects } from "../../../packages/core/src/projects.ts";\n',
    });

    const fromScripts = copyOfWorkingTree();
    plant(fromScripts, {
      "scripts/deep.ts": 'export { Projects } from "../packages/core/src/projects.ts";\n',
    });

    const named = importCheck(byName);
    const pathed = importCheck(byPath);
    const scripted = importCheck(fromScripts);

    expect(named.output).toContain("no-import-past-entry-points");
    expect(named.status).not.toBe(0);
    expect(pathed.output).toContain("no-import-past-entry-points");
    expect(pathed.status).not.toBe(0);
    expect(scripted.output).toContain("no-import-past-entry-points");
    expect(scripted.status).not.toBe(0);
  });

  it("fails an import cycle", () => {
    const copy = copyOfWorkingTree();
    plant(copy, {
      "packages/core/src/ring-a.ts":
        'import { b } from "./ring-b.ts";\nexport const a = () => b();\n',
      "packages/core/src/ring-b.ts":
        'import { a } from "./ring-a.ts";\nexport const b = () => a();\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("no-cycle");
    expect(status).not.toBe(0);
  });

  it("fails an import of Electron into the Host program and into the Core's Host half", () => {
    const program = copyOfWorkingTree();
    plant(program, { "programs/host/src/window.ts": 'import "electron";\n' });
    const coreHostHalf = copyOfWorkingTree();
    plant(coreHostHalf, {
      "packages/core/src/database/window.ts": 'import "electron";\nexport const window = 1;\n',
      "packages/core/src/database/migrations.ts": `import "./window.ts";\n`,
    });

    const inProgram = importCheck(program);
    const inCore = importCheck(coreHostHalf);

    expect(inProgram.output).toContain("no-electron-in-host");
    expect(inProgram.status).not.toBe(0);
    expect(inCore.output).toContain("no-electron-in-host");
    expect(inCore.status).not.toBe(0);
  });

  it("fails an import into the Shell of a Module, of another program and of the Core's Host half, also through another file or the Client half", () => {
    const ofModule = copyOfWorkingTree();
    twoModules(ofModule);
    plant(ofModule, {
      "programs/shell/src/probe.ts":
        'export { alpha } from "../../../modules/alpha/src/index.ts";\n',
    });
    const ofProgram = copyOfWorkingTree();
    plant(ofProgram, {
      "programs/shell/src/probe.ts": 'export { hostModules } from "../../host/src/modules.ts";\n',
    });
    // By path: in a copy, the Core's name leads to this working tree's Core.
    const ofHostHalf = copyOfWorkingTree();
    plant(ofHostHalf, {
      "programs/shell/src/relay.ts":
        'export { startHost } from "../../../packages/core/src/host.ts";\n',
      "programs/shell/src/probe.ts": 'export { startHost } from "./relay.ts";\n',
    });

    // A Host-only part of the Core, reached through the Core's Client half.
    const throughClientHalf = copyOfWorkingTree();
    plant(throughClientHalf, {
      "packages/core/src/client/held.ts": `import "../projects.ts";\n${readFileSync(
        join(repo, "packages/core/src/client/held.ts"),
        "utf8",
      )}`,
      "programs/shell/src/probe.ts":
        'export type { ShellChannel } from "../../../packages/core/src/client.ts";\n',
    });

    for (const copy of [ofModule, ofProgram, ofHostHalf, throughClientHalf]) {
      const { output, status } = importCheck(copy);

      expect(output).toContain("shell-imports-no-module-or-host: programs/shell/src/probe.ts");
      expect(status).not.toBe(0);
    }
  });

  it("fails an import of React into the Core's connection and state code, also through another file", () => {
    const direct = copyOfWorkingTree();
    plant(direct, {
      "packages/core/src/client/held.ts":
        'import { useState } from "react";\nexport const held = useState;\n',
    });
    const throughAnother = copyOfWorkingTree();
    plant(throughAnother, {
      "packages/core/src/hooks.ts": 'export { useAtomValue } from "@effect/atom-react";\n',
      "packages/core/src/client/window.ts": 'export { useAtomValue } from "../hooks.ts";\n',
    });

    const inDirect = importCheck(direct);
    const inAnother = importCheck(throughAnother);

    expect(inDirect.output).toContain("client-state-imports-no-react");
    expect(inDirect.status).not.toBe(0);
    expect(inAnother.output).toContain("client-state-imports-no-react");
    expect(inAnother.status).not.toBe(0);
  });

  it("fails an import of React into a Module's state half, also through the Core's frame", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    symlinkSync(
      join(repo, "packages/core"),
      join(copy, "modules/alpha/node_modules/@dm-bench/core"),
    );
    plant(copy, {
      "modules/alpha/src/client/state.ts": 'export { mountWindow } from "@dm-bench/core/frame";\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("client-state-imports-no-react");
    expect(output).toContain("modules/alpha/src/client/state.ts");
    expect(status).not.toBe(0);
  });

  it("fails when dependency-cruiser's compiler is missing", () => {
    const copy = copyOfWorkingTree();

    const { output, status } = importCheck(copy, {
      NODE_OPTIONS: `--import ${join(repo, "scripts/fixtures/hide-typescript.mjs")}`,
    });

    expect(output).toContain("compiler");
    expect(status).not.toBe(0);
  });
});

const title = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const lint = (copy: string) => {
  const run = spawnSync(join(repo, "node_modules/.bin/effect-tsgo"), ["vp", "lint"], {
    cwd: copy,
    encoding: "utf8",
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the lint", { timeout: 60_000 }, () => {
  it("fails a component that holds a text of its own, as a child or as an attribute", () => {
    const asChild = copyOfWorkingTree();
    plant(asChild, {
      "packages/core/src/frame/own-text.tsx":
        'export const OwnText = () => <p className="text-sm">Pick a folder</p>;\n',
    });
    const asAttribute = copyOfWorkingTree();
    plant(asAttribute, {
      "packages/core/src/frame/own-text.tsx":
        'export const OwnText = () => <main aria-label="Session" className="flex-1" />;\n',
    });

    const child = lint(asChild);
    const attribute = lint(asAttribute);

    expect(child.output).toContain("jsx-no-literals");
    expect(child.status).not.toBe(0);
    expect(attribute.output).toContain("no-own-text-attribute");
    expect(attribute.status).not.toBe(0);
  });

  it("fails a Harness's name in an identifier, a string, a text of the interface and an import path", () => {
    const [first = "", second = "", third = "", fourth = ""] = harnessNames;
    const escaped = Array.from(
      { length: first.length },
      (_, index) => `\\u${first.charCodeAt(index).toString(16).padStart(4, "0")}`,
    );
    const planted = {
      identifier: `export const ask${title(first)}Twice = 1;\n`,
      string: `export const label = "Working with ${title(second)} now";\n`,
      escapedTemplate: `export const label = \`Working with ${escaped.join("")}\`;\n`,
      expression: `export const Label = () => <p>{"${third.toUpperCase()}_RUN"}</p>;\n`,
      interfaceText: `// oxlint-disable-next-line react/jsx-no-literals\nexport const Label = () => <p>Working with ${title(first)}</p>;\n`,
      importPath: `export { Projects } from "@dm-bench/harness-${fourth}/host";\n`,
    };
    const results = Object.entries(planted).map(([name, content]) => {
      const copy = copyOfWorkingTree();
      plant(copy, { [`packages/core/src/${name}.tsx`]: content });
      return { name, ...lint(copy) };
    });

    for (const { name, output, status } of results) {
      expect(output, name).toContain("no-harness-name");
      expect(status, name).not.toBe(0);
    }
  });

  it("lets a Harness Adapter's package, a registering list and a comment name a Harness", () => {
    const [name = ""] = harnessNames;
    const code = `// Drives ${name}.\nexport const ${name}Adapter = "${name}";\n`;
    const copy = copyOfWorkingTree();
    plant(copy, {
      [`modules/harness-${name}/src/host.ts`]: code,
      "programs/host/src/modules.ts": `${code}export const hostModules = [];\n`,
      "packages/core/src/commented.ts": `// A comment may name ${name}.\nexport const commented = 1;\n`,
    });

    const { output, status } = lint(copy);

    expect(output).not.toContain("no-harness-name");
    expect(status, output).toBe(0);
  });

  it("passes this working tree", () => {
    const { output, status } = lint(copyOfWorkingTree());

    expect(status, output).toBe(0);
  });
});

const git = (copy: string, args: ReadonlyArray<string>) =>
  spawnSync("git", args, { cwd: copy, encoding: "utf8" });

// A Git repository of this working tree with packages of its own, installed from the
// local store, which also installs the hooks; its first commit already runs them.
const repositoryOfWorkingTree = (): string => {
  const copy = filesOfWorkingTree();
  git(copy, ["init", "--quiet", "--initial-branch=main"]);
  git(copy, ["config", "user.name", "Check"]);
  git(copy, ["config", "user.email", "check@example.invalid"]);
  const installed = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile"], {
    cwd: copy,
    encoding: "utf8",
  });
  expect(installed.status, `${installed.stdout}${installed.stderr}`).toBe(0);
  git(copy, ["add", "--all"]);
  const started = git(copy, ["commit", "--quiet", "--message", "start"]);
  expect(started.status, `${started.stdout}${started.stderr}`).toBe(0);
  git(copy, ["tag", "start"]);
  return copy;
};

const commit = (copy: string, files: Record<string, string>) => {
  plant(copy, files);
  git(copy, ["add", ...Object.keys(files)]);
  const run = git(copy, ["commit", "--message", "change"]);
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the pre-commit hook", { timeout: 120_000 }, () => {
  let copy = "";
  const kept: Array<string> = [];
  beforeAll(() => {
    copy = repositoryOfWorkingTree();
    kept.push(...copies.splice(0));
  }, 300_000);
  afterEach(() => {
    git(copy, ["reset", "--hard", "--quiet", "start"]);
    git(copy, ["clean", "-d", "--force", "--quiet"]);
  });
  afterAll(() => {
    for (const folder of kept) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("formats the staged files and commits them formatted", () => {
    const { output, status } = commit(copy, {
      "packages/core/src/spacing.ts": "export const   spacing=1\n",
    });

    expect(status, output).toBe(0);
    expect(git(copy, ["show", "HEAD:packages/core/src/spacing.ts"]).stdout).toBe(
      "export const spacing = 1;\n",
    );
  });

  it("blocks a commit that breaks a file outside the commit", () => {
    const shapes = git(copy, ["show", "HEAD:packages/core/src/shapes.ts"]).stdout;

    const { output, status } = commit(copy, {
      "packages/core/src/shapes.ts": shapes.replace(
        "export const connectionPath",
        "export const pathOfTheConnection",
      ),
    });

    expect(output).toContain("connectionPath");
    expect(status).not.toBe(0);
  });

  it("runs no tests", () => {
    const { output, status } = commit(copy, {
      "packages/core/src/fails.test.ts":
        'import { expect, it } from "vite-plus/test";\n\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
    });

    expect(status, output).toBe(0);
  });
});
