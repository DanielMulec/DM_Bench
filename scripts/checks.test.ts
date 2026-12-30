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

const childTimeoutMillis = 120_000;

const filesOfWorkingTree = (): string => {
  const copy = mkdtempSync(join(tmpdir(), "dm-bench-checks-"));
  copies.push(copy);
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repo, encoding: "utf8", timeout: childTimeoutMillis },
  )
    .split("\0")
    .filter((file) => file.length > 0 && existsSync(join(repo, file)));
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(repo, file), join(copy, file));
  }
  return copy;
};

// Only for checks that read the installed packages: anything run through pnpm in such a copy
// would install into the linked packages of this working tree.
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

const modulePackage = (name: string) =>
  JSON.stringify({
    name: `@dm-bench/${name}`,
    type: "module",
    exports: { "./index": "./src/index.ts" },
  });

const linkModule = (copy: string, from: string, to: string) => {
  mkdirSync(join(copy, `modules/${from}/node_modules/@dm-bench`), { recursive: true });
  symlinkSync(
    join(copy, `modules/${to}`),
    join(copy, `modules/${from}/node_modules/@dm-bench/${to}`),
  );
};

const twoModules = (copy: string) => {
  plant(copy, {
    "modules/alpha/package.json": modulePackage("alpha"),
    "modules/alpha/src/index.ts": 'export const alpha = "alpha";\n',
    "modules/beta/package.json": modulePackage("beta"),
    "modules/beta/src/index.ts": 'export const beta = "beta";\n',
  });
  linkModule(copy, "alpha", "beta");
};

const harnessAdapterBesideModules = (copy: string) => {
  twoModules(copy);
  plant(copy, {
    "modules/harness-probe/package.json": modulePackage("harness-probe"),
    "modules/harness-probe/src/index.ts": 'export const probe = "probe";\n',
  });
  linkModule(copy, "alpha", "harness-probe");
  linkModule(copy, "harness-probe", "alpha");
};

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
    timeout: childTimeoutMillis,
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

  it("passes an import from one Module into another through its listed entry points", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    plant(copy, {
      "modules/alpha/src/index.ts":
        'import { beta } from "@dm-bench/beta/index";\nexport const alpha = beta;\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("no import rule broken");
    expect(status).toBe(0);
  });

  it("fails an import from one Module into another past its listed entry points, by name and by path", () => {
    const secret = { "modules/beta/src/secret.ts": 'export const secret = "secret";\n' };
    const byName = copyOfWorkingTree();
    twoModules(byName);
    plant(byName, {
      ...secret,
      "modules/alpha/src/index.ts":
        'export { secret as alpha } from "@dm-bench/beta/src/secret.ts";\n',
    });
    const byPath = copyOfWorkingTree();
    twoModules(byPath);
    plant(byPath, {
      ...secret,
      "modules/alpha/src/index.ts": 'export { secret as alpha } from "../../beta/src/secret.ts";\n',
    });

    for (const copy of [byName, byPath]) {
      const { output, status } = importCheck(copy);

      expect(output).toContain("no-import-past-entry-points: modules/alpha/src/index.ts");
      expect(status).not.toBe(0);
    }
  });

  it("fails an import cycle between two Modules through their listed entry points", () => {
    const copy = copyOfWorkingTree();
    twoModules(copy);
    linkModule(copy, "beta", "alpha");
    plant(copy, {
      "modules/alpha/src/index.ts":
        'import { beta } from "@dm-bench/beta/index";\nexport const alpha = () => beta();\n',
      "modules/beta/src/index.ts":
        'import { alpha } from "@dm-bench/alpha/index";\nexport const beta = () => alpha();\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("no-cycle");
    expect(status).not.toBe(0);
  });

  it("fails an import of a Harness Adapter into a Module", () => {
    const copy = copyOfWorkingTree();
    harnessAdapterBesideModules(copy);
    plant(copy, {
      "modules/alpha/src/index.ts":
        'export { probe as alpha } from "@dm-bench/harness-probe/index";\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain("no-module-imports-harness-adapter: modules/alpha/src/index.ts");
    expect(status).not.toBe(0);
  });

  it("fails an import of a Module into a Harness Adapter", () => {
    const copy = copyOfWorkingTree();
    harnessAdapterBesideModules(copy);
    plant(copy, {
      "modules/harness-probe/src/index.ts":
        'export { alpha as probe } from "@dm-bench/alpha/index";\n',
    });

    const { output, status } = importCheck(copy);

    expect(output).toContain(
      "harness-adapter-imports-no-module: modules/harness-probe/src/index.ts",
    );
    expect(status).not.toBe(0);
  });

  it("fails an import of a Module in a program anywhere but its registering list", () => {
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

  it("fails the Host's code reached from the code of the Window's page, also through a file they share", () => {
    const direct = copyOfWorkingTree();
    plant(direct, {
      "packages/core/src/frame/probe.ts": 'export { Projects } from "../projects.ts";\n',
    });
    const throughShared = copyOfWorkingTree();
    plant(throughShared, {
      "packages/core/src/shapes/relay.ts": 'export { Projects } from "../projects.ts";\n',
      "packages/core/src/client/probe.ts": 'export { Projects } from "../shapes/relay.ts";\n',
    });
    const ofProgram = copyOfWorkingTree();
    plant(ofProgram, {
      "packages/ui/src/probe.ts":
        'export { hostModules } from "../../../programs/host/src/modules.ts";\n',
    });

    const reports = {
      "packages/core/src/frame/probe.ts": importCheck(direct),
      "packages/core/src/client/probe.ts": importCheck(throughShared),
      "packages/ui/src/probe.ts": importCheck(ofProgram),
    };

    for (const [from, { output, status }] of Object.entries(reports)) {
      expect(output, from).toContain(`window-code-reaches-no-host-code: ${from}`);
      expect(status, from).not.toBe(0);
    }
  });

  it("fails a Node module reached from the code of the Window's page, directly, through the shapes or through a file beside it", () => {
    const copy = copyOfWorkingTree();
    plant(copy, {
      "packages/ui/src/probe.ts": 'import "node:fs";\nexport const probe = 1;\n',
      "packages/core/src/shapes/probe.ts": 'import "node:path";\nexport const probe = 1;\n',
      "packages/core/src/client/probe.ts": 'export { probe } from "../shapes/probe.ts";\n',
      "modules/session-view/src/runtime-relay.ts": 'import "fs";\nexport const relay = 1;\n',
      "modules/session-view/src/window/probe.ts": 'export { relay } from "../runtime-relay.ts";\n',
    });

    const { output, status } = importCheck(copy);

    for (const from of [
      "packages/ui/src/probe.ts",
      "packages/core/src/client/probe.ts",
      "modules/session-view/src/window/probe.ts",
    ]) {
      expect(output, from).toContain(`window-code-reaches-no-host-code: ${from}`);
    }
    expect(status).not.toBe(0);
  });

  it("fails React and the Window's frame reached from the Core's Host half through another file", () => {
    const ofReact = copyOfWorkingTree();
    plant(ofReact, {
      "packages/core/src/hooks-probe.ts": 'export { useState } from "react";\n',
      ...withLine(
        ofReact,
        "packages/core/src/projects.ts",
        'export { useState } from "./hooks-probe.ts";',
      ),
    });
    const ofFrame = copyOfWorkingTree();
    plant(ofFrame, {
      "packages/core/src/frame-relay.ts": 'export { mountWindow } from "./frame/window.tsx";\n',
      ...withLine(
        ofFrame,
        "packages/core/src/projects.ts",
        'export { mountWindow } from "./frame-relay.ts";',
      ),
    });

    for (const copy of [ofReact, ofFrame]) {
      const { output, status } = importCheck(copy);

      expect(output).toContain("host-code-reaches-no-react: packages/core/src/host.ts");
      expect(status).not.toBe(0);
    }
  });

  it("fails when dependency-cruiser's compiler is missing", () => {
    const copy = copyOfWorkingTree();

    const { output, status } = importCheck(copy, {
      NODE_OPTIONS: `--import ${new URL("fixtures/hide-typescript.mjs", import.meta.url).href}`,
    });

    expect(output).toContain("compiler");
    expect(status).not.toBe(0);
  });
});

const title = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

// One line per report, `<file>:<line>:<col>: …`, whatever format vp would pick for the
// terminal or the agent it runs under.
const lint = (copy: string) => {
  const run = spawnSync(
    join(repo, "node_modules/.bin/effect-tsgo"),
    ["vp", "lint", "--format=unix"],
    { cwd: copy, encoding: "utf8", timeout: childTimeoutMillis },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

const reportsOn = (output: string, file: string) =>
  output
    .split("\n")
    .filter((line) => line.startsWith(`${file}:`))
    .join("\n");

const switchOffFile = (name: string) => `packages/core/src/switch-off-${name}.ts`;

const fnAtomFile = (name: string) => `packages/core/src/${name}.ts`;

const commentFile = (name: string) => `packages/core/src/comments-${name}.tsx`;
const rawControlFile = (name: string) => `modules/session-view/src/window/raw-${name}.tsx`;
const childFile = (name: string) => `scripts/child-${name}.test.ts`;
const childRun = (options: string) =>
  `import { execFileSync } from "node:child_process";\nexecFileSync("true", []${options});\n`;
const effectFile = (name: string) => `modules/session-view/src/window/effect-${name}.tsx`;
const colourFile = (name: string) => `modules/session-view/src/window/colour-${name}.tsx`;

const libraryFile = (name: string) => `packages/ui/src/planted-${name}.tsx`;

const plantedCases = (fileOf: (name: string) => string, cases: Record<string, string>) =>
  Object.fromEntries(Object.entries(cases).map(([name, code]) => [fileOf(name), code]));

const expectRule = (
  output: string,
  rule: string,
  fileOf: (name: string) => string,
  cases: { readonly fails: object; readonly passes: object },
) => {
  for (const name of Object.keys(cases.fails)) {
    expect(reportsOn(output, fileOf(name)), name).toContain(rule);
  }
  for (const name of Object.keys(cases.passes)) {
    expect(reportsOn(output, fileOf(name)), name).not.toContain(rule);
  }
};

const numberedExports = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const n${index} = ${index};`);

const lintPlanted = (files: Record<string, string>) => {
  const copy = copyOfWorkingTree();
  plant(copy, files);
  return lint(copy);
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
    const code = `// Drives ${name} (#38).\nexport const ${name}Adapter = "${name}";\n`;
    const copy = copyOfWorkingTree();
    plant(copy, {
      [`modules/harness-${name}/src/host.ts`]: code,
      "programs/host/src/modules.ts": `${code}export const hostModules = [];\n`,
      "packages/core/src/commented.ts": `// A comment may name ${name} (#38).\nexport const commented = 1;\n`,
    });

    const { output, status } = lint(copy);

    expect(output).not.toContain("no-harness-name");
    expect(status, output).toBe(0);
  });

  it("fails a comment that switches off a lint rule without a reason, in each form, and passes it with one", () => {
    const rule = "eslint/no-debugger";
    const forms = {
      "next-line": (reason: string) => `// oxlint-disable-next-line ${rule}${reason}\n  debugger;`,
      "same-line": (reason: string) => `debugger; // oxlint-disable-line ${rule}${reason}`,
      "block-next-line": (reason: string) =>
        `/* oxlint-disable-next-line ${rule}${reason} */\n  debugger;`,
      "block-range": (reason: string) =>
        `/* oxlint-disable ${rule}${reason} */\n  debugger;\n  /* oxlint-enable ${rule} */`,
      "eslint-next-line": (reason: string) =>
        `// eslint-disable-next-line ${rule}${reason}\n  debugger;`,
      "eslint-same-line": (reason: string) => `debugger; // eslint-disable-line ${rule}${reason}`,
      "eslint-block-range": (reason: string) =>
        `/* eslint-disable ${rule}${reason} */\n  debugger;\n  /* eslint-enable ${rule} */`,
    };
    const planted = Object.fromEntries(
      Object.entries(forms).flatMap(([form, written]) => [
        [switchOffFile(form), `export const stop = () => {\n  ${written("")}\n};\n`],
        [
          switchOffFile(`${form}-reasoned`),
          `export const stop = () => {\n  ${written(" -- the planted pause on purpose")}\n};\n`,
        ],
      ]),
    );

    const { output } = lintPlanted(planted);

    for (const form of Object.keys(forms)) {
      expect(reportsOn(output, switchOffFile(form)), form).toContain("require-suppression-reason");
      expect(reportsOn(output, switchOffFile(`${form}-reasoned`)), form).toBe("");
    }
  });

  it("fails a switch-off comment of Effect's own, with and without a reason", () => {
    const comments = {
      "effect-next-line": "// @effect-diagnostics-next-line globalDate:off",
      "effect-next-line-reasoned":
        "// @effect-diagnostics-next-line globalDate:off -- the planted clock on purpose",
      "effect-file": "/* @effect-diagnostics globalDate:off */",
      "effect-file-reasoned": "/* @effect-diagnostics globalDate:off -- the planted clock */",
    };
    const mentions = {
      "effect-mentioned":
        "// Effect's @effect-diagnostics comments are written as lint switch-offs (#50).",
      "effect-other-word": "// @effect-diagnostics-example is no switch-off (#50).",
    };

    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries({ ...comments, ...mentions }).map(([name, comment]) => [
          switchOffFile(name),
          `${comment}\nexport const one = 1;\n`,
        ]),
      ),
    );

    for (const name of Object.keys(comments)) {
      expect(reportsOn(output, switchOffFile(name)), name).toContain("require-suppression-reason");
    }
    for (const name of Object.keys(mentions)) {
      expect(reportsOn(output, switchOffFile(name)), name).toBe("");
    }
  });

  it("finds no comment in this working tree that switches off the rule asking for a reason", () => {
    // The lint cannot see such a comment: it switches off the very report about itself.
    const found = spawnSync(
      "git",
      [
        "grep",
        "--untracked",
        "--line-number",
        "--extended-regexp",
        "(oxlint|eslint)-disable.*require-suppression-reason",
        "--",
        ".",
        ":!scripts/checks.test.ts",
      ],
      { cwd: repo, encoding: "utf8", timeout: childTimeoutMillis },
    );

    expect(found.stdout).toBe("");
    expect(found.status, found.stderr).toBe(1);
  });

  it("fails a comment that switches off the type checker without a reason", () => {
    const comments = {
      "ts-expect-error": "// @ts-expect-error",
      "ts-expect-error-block": "/* @ts-expect-error */",
      "ts-ignore": "// @ts-ignore",
      "ts-nocheck": "// @ts-nocheck",
    };

    const output = lintPlanted(
      Object.fromEntries(
        Object.entries(comments).map(([name, comment]) => [
          switchOffFile(name),
          `${comment}\nexport const count: number = "one";\n`,
        ]),
      ),
    ).output;

    for (const name of Object.keys(comments)) {
      expect(reportsOn(output, switchOffFile(name)), name).toContain("ban-ts-comment");
    }
  });

  it("fails a test that waits on a real timer or sleeps on the live clock, in test files and their support files", () => {
    const planted = {
      "packages/core/src/waits-on-timer.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await new Promise((resolve) => setTimeout(resolve, 100));",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/waits-on-global-timer.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await new Promise((resolve) => globalThis.setTimeout(resolve, 100));",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/waits-on-timer-promise.test.ts": [
        'import { setTimeout as sleep } from "node:timers/promises";',
        'import { expect, it } from "vite-plus/test";',
        'it("waits", async () => {',
        "  await sleep(100);",
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/sleeps-live.test.ts": [
        'import { assert, it } from "@effect/vitest";',
        'import { Effect } from "effect";',
        'it.live("sleeps", () =>',
        "  Effect.gen(function* () {",
        '    yield* Effect.sleep("1 second");',
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "packages/core/src/sleeps-run.test.ts": [
        'import { Effect } from "effect";',
        'import { expect, it } from "vite-plus/test";',
        'it("sleeps", async () => {',
        '  await Effect.runPromise(Effect.sleep("1 second"));',
        "  expect(1).toBe(1);",
        "});",
      ],
      "packages/core/src/sleeps-live-imported.test.ts": [
        'import { assert, live } from "@effect/vitest";',
        'import { Effect } from "effect";',
        'live("sleeps", () =>',
        "  Effect.gen(function* () {",
        '    yield* Effect.sleep("1 second");',
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "packages/core/src/sleeps-run-later.test.ts": [
        'import { Effect } from "effect";',
        'import { expect, it } from "vite-plus/test";',
        'it("sleeps", async () => {',
        '  const pause = Effect.sleep("1 second");',
        "  await Effect.runPromise(pause);",
        "  expect(1).toBe(1);",
        "});",
      ],
      "programs/window/test-support/waits.ts": [
        "export const waitABit = () => new Promise((resolve) => setTimeout(resolve, 100));",
      ],
    };

    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries(planted).map(([file, lines]) => [file, `${lines.join("\n")}\n`]),
      ),
    );

    for (const file of Object.keys(planted)) {
      expect(reportsOn(output, file), file).toContain("no-real-time-wait-in-tests");
    }
  });

  it("passes a test that moves Effect's test clock and a journey that polls for a state of the page", () => {
    const planted = {
      "packages/core/src/moves-test-clock.test.ts": [
        'import { assert, it } from "@effect/vitest";',
        'import { Effect, Fiber } from "effect";',
        'import { TestClock } from "effect/testing";',
        'it.effect("sleeps on the test clock", () =>',
        "  Effect.gen(function* () {",
        '    const sleeping = yield* Effect.forkChild(Effect.sleep("1 second"));',
        '    yield* TestClock.adjust("1 second");',
        "    yield* Fiber.join(sleeping);",
        "    assert.isTrue(true);",
        "  }),",
        ");",
      ],
      "programs/window/src/polls.browser.test.ts": [
        'import { expect, it } from "vite-plus/test";',
        'it("polls for a state of the page", async () => {',
        '  await expect.poll(() => document.title).toBe("");',
        "});",
      ],
      "programs/window/test-support/cancels.ts": [
        'import { clearTimeout } from "node:timers";',
        "export const cancel = clearTimeout;",
      ],
    };

    const { output, status } = lintPlanted(
      Object.fromEntries(
        Object.entries(planted).map(([file, lines]) => [file, `${lines.join("\n")}\n`]),
      ),
    );

    for (const file of Object.keys(planted)) {
      expect(reportsOn(output, file), file).toBe("");
    }
    expect(status, output).toBe(0);
  });

  it("fails a function atom that does not say whether its calls may overlap, and passes one that does", () => {
    const declared = [
      "type Fn = (...args: ReadonlyArray<unknown>) => unknown;",
      "declare const runtime: { fn: Fn & (() => Fn) };",
      "declare const sessionRuntime: { fn: Fn };",
      "declare const Atom: { fn: Fn };",
      "declare const Effect: { fn: (name: string) => Fn };",
    ].join("\n");
    const fails = {
      "fn-runtime": "export const send = runtime.fn(() => 1);",
      "fn-named-runtime": "export const send = sessionRuntime.fn(() => 1);",
      "fn-atom": "export const send = Atom.fn(() => 1);",
      "fn-curried": "export const send = runtime.fn()(() => 1);",
      "fn-other-option": "export const send = runtime.fn(() => 1, { initialValue: 0 });",
    };
    const passes = {
      "fn-concurrent": "export const send = runtime.fn(() => 1, { concurrent: true });",
      "fn-not-concurrent": "export const send = Atom.fn(() => 1, { concurrent: false });",
      "fn-curried-concurrent": "export const send = runtime.fn()(() => 1, { concurrent: true });",
      "fn-effect": 'export const send = Effect.fn("send")(() => 1);',
    };
    const { output } = lintPlanted(
      Object.fromEntries(
        Object.entries({ ...fails, ...passes }).map(([name, code]) => [
          fnAtomFile(name),
          `${declared}\n${code}\n`,
        ]),
      ),
    );

    for (const name of Object.keys(fails)) {
      expect(reportsOn(output, fnAtomFile(name)), name).toContain("explicit-fn-concurrency");
    }
    for (const name of Object.keys(passes)) {
      expect(reportsOn(output, fnAtomFile(name)), name).not.toContain("explicit-fn-concurrency");
    }
  });

  it("fails a file of the product's code over 400 lines of code, and passes a test and blank or comment lines", () => {
    const files = {
      long: "packages/core/src/long.ts",
      longTest: "packages/core/src/long.test.ts",
      padded: "packages/core/src/padded.ts",
    };
    const padding = Array.from({ length: 150 }, () => "\n\n// Padding (#52).");

    const { output } = lintPlanted({
      [files.long]: `${numberedExports(401).join("\n")}\n`,
      [files.longTest]: `${numberedExports(401).join("\n")}\n`,
      [files.padded]: `${numberedExports(400).join("\n")}${padding.join("")}\n`,
    });

    expect(reportsOn(output, files.long)).toContain("max-lines");
    expect(reportsOn(output, files.longTest)).not.toContain("max-lines");
    expect(reportsOn(output, files.padded)).not.toContain("max-lines");
  });

  it("fails a comment of the product's code or of a test's support file that code could say, and passes directives, citations and JSDoc on contracts", () => {
    const fails = {
      line: "// Counts up.\nexport const count = 1;\n",
      block: "/* Counts up. */\nexport const count = 1;\n",
      jsx: "export const Note = () => <p>{/* A note. */}</p>;\n",
      lineRun: "export const count = 1;\n// Counts up,\n// and down.\n",
      lookalikeDirective: "// @vite-ignored, as a note.\nexport const count = 1;\n",
      internalJsDoc:
        "export const one = 1;\n/** Counts. */\nconst count = one;\nexport const counted = count;\n",
      citedInternalJsDoc:
        "export const one = 1;\n/** Counts (#52). */\nconst count = one;\nexport const counted = count;\n",
      jsDocInBody:
        "export const outer = () => {\n  /** Inside. */\n  const inner = 1;\n  return inner;\n};\n",
      jsDocInExpression: "export const value = Number(/** Why three. */ 3);\n",
      privateMember:
        "export class Counter {\n  /** Private. */\n  #count = 1;\n  read = () => this.#count;\n}\n",
      header: "/** The planted module. */\nconst count = 1;\nexport const counted = count;\n",
      reexportHeader:
        '/** The planted entry. */\nexport { count } from "./comments-exported.tsx";\n',
      longJsDoc: "/**\n * One (#52).\n * Two.\n * Three.\n * Four.\n */\nexport const count = 1;\n",
      longLineRun: "// One (#52).\n// Two.\n// Three.\n// Four.\nexport const count = 1;\n",
      localReference:
        "// As in Orca (#88, `references/orca/src/main.ts:3`).\nexport const count = 1;\n",
    };
    const passes = {
      directive:
        "export const stop = () => {\n  // oxlint-disable-next-line eslint/no-debugger -- the planted pause\n  debugger;\n};\n",
      reference: '/// <reference types="vite-plus/client" />\nexport const count = 1;\n',
      viteIgnore: 'export const load = () => import(/* @vite-ignore */ String("./count.ts"));\n',
      pure: "export const frozen = /* #__PURE__ */ Object.freeze({});\n",
      url: "// The Harness writes it first: https://example.com/notes\nexport const count = 1;\n",
      adr: "/* As ADRs 0003 and 0031 decide. */\nexport const count = 1;\n",
      issue: "// Found in #52.\nexport const count = 1;\n",
      citedLineRun: "export const count = 1;\n// Counts up,\n// as #52 found.\n",
      citedHeader:
        "/** The planted module (ADR 0031). */\nconst count = 1;\nexport const counted = count;\n",
      exported: "/** Counts. */\nexport const count = 1;\n",
      exportedMember:
        "export interface Counter {\n  /** How far. */\n  readonly count: number;\n}\n",
      typeMember:
        'interface Counter {\n  /** How far. */\n  readonly count: number;\n}\n/** A counter\'s count. */\ntype Count = Counter["count"];\nexport const count: Count = 1;\n',
      publicMember: "export class Counter {\n  /** How far. */\n  readonly count = 1;\n}\n",
      serviceMember:
        "declare class Service<T> {\n  readonly shape: T;\n}\nexport class Counter extends Service<{\n  /** How far. */\n  readonly count: number;\n}> {}\n",
      schemaField:
        "declare const Struct: (fields: object) => object;\nexport const Count = Struct({\n  /** How far. */\n  count: 1,\n});\n",
      listEntry:
        'declare const make: (name: string) => object;\nexport const all = [\n  /** The first. */\n  make("first"),\n];\n',
    };
    const inTest = "packages/core/src/comments.test.ts";
    const inTestSupport = "programs/window/test-support/comments.ts";

    const { output } = lintPlanted({
      ...plantedCases(commentFile, { ...fails, ...passes }),
      [inTest]: "// Counts up.\nexport const count = 1;\n",
      [inTestSupport]: "// Counts up.\nexport const count = 1;\n",
    });

    expectRule(output, "restricted-comments", commentFile, { fails, passes });
    expect(reportsOn(output, inTest)).not.toContain("restricted-comments");
    expect(reportsOn(output, inTestSupport)).toContain("restricted-comments");
  });

  it("fails a raw select, checkbox or radio outside the shared interface library", () => {
    const fails = {
      select: "export const Raw = () => <select />;\n",
      checkbox: 'export const Raw = () => <input type="checkbox" />;\n',
      radio: 'export const Raw = () => <input type={"radio"} />;\n',
      capitals: 'export const Raw = () => <input type="CHECKBOX" />;\n',
      unknownType: "export const Raw = ({ kind }: { kind: string }) => <input type={kind} />;\n",
      spread: 'export const Raw = (props: object) => <input type="text" {...props} />;\n',
    };
    const passes = {
      text: 'export const Raw = () => <input type="text" />;\n',
      untyped: "export const Raw = () => <input />;\n",
      typedAfterSpread:
        'export const Raw = (props: object) => <input {...props} type="search" />;\n',
      textarea: "export const Raw = () => <textarea />;\n",
    };
    const inLibrary = {
      select: "export const Raw = () => <select />;\n",
      checkbox: 'export const Raw = () => <input type="checkbox" />;\n',
      radio: 'export const Raw = () => <input type="radio" />;\n',
    };

    const { output } = lintPlanted({
      ...plantedCases(rawControlFile, { ...fails, ...passes }),
      ...plantedCases(libraryFile, inLibrary),
    });

    expectRule(output, "no-raw-form-controls", rawControlFile, { fails, passes });
    expectRule(output, "no-raw-form-controls", libraryFile, { fails: {}, passes: inLibrary });
  });

  it("fails a synchronous child process without a timeout, in the product and in a test", () => {
    const fails = { none: childRun(""), noTimeout: childRun(', { encoding: "utf8" }') };
    const passes = { timeout: childRun(", { timeout: 1000 }") };

    const { output } = lintPlanted({
      ...plantedCases(childFile, { ...fails, ...passes }),
      "packages/core/src/child.ts": childRun(""),
    });

    expectRule(output, "require-sync-child-timeout", childFile, { fails, passes });
    expect(reportsOn(output, "packages/core/src/child.ts")).toContain("require-sync-child-timeout");
  });

  it("fails a React effect, by its name, under another name and through React's object, and passes a reasoned bridge", () => {
    const fails = {
      named:
        'import { useEffect } from "react";\nexport const useTick = () => useEffect(() => {}, []);\n',
      aliased:
        'import { useLayoutEffect as onDraw } from "react";\nexport const useTick = () => onDraw(() => {}, []);\n',
      namespace:
        'import * as React from "react";\nexport const useTick = () => React.useEffect(() => {}, []);\n',
      default:
        'import React from "react";\nexport const useTick = () => React.useInsertionEffect(() => {}, []);\n',
      stringKey:
        'import * as React from "react";\nexport const useTick = () => React["useEffect"](() => {}, []);\n',
      destructured:
        'import * as React from "react";\nconst { useEffect } = React;\nexport const useTick = () => useEffect(() => {}, []);\n',
    };
    const passes = {
      bridge:
        'import { useEffect } from "react";\nexport const useTick = () => {\n  // oxlint-disable-next-line dm-bench/no-use-effect -- the planted bridge\n  useEffect(() => {}, []);\n};\n',
      ownFunction:
        "const useEffect = (run: () => void) => run();\nexport const useTick = () => useEffect(() => {});\n",
      shadowed:
        'import * as React from "react";\nexport const tick = (React: { useEffect: () => void }) => React.useEffect();\nexport const version = React.version;\n',
    };

    const { output } = lintPlanted(plantedCases(effectFile, { ...fails, ...passes }));

    expectRule(output, "no-use-effect", effectFile, { fails, passes });
  });

  it("fails a palette or arbitrary colour in class names outside the shared interface library, and passes the tokens and other strings", () => {
    const fails = {
      palette: 'export const C = () => <p className="p-2 bg-red-500" />;\n',
      white: 'export const C = () => <p className="text-white" />;\n',
      named: 'export const C = () => <p className="bg-[red]" />;\n',
      arbitraryOpacity: 'export const C = () => <p className="bg-red-500/[0.4]" />;\n',
      property: 'export const C = () => <p className="[color:#fff]" />;\n',
      opacity: "export const rowClass = `border-zinc-200/50 p-2`;\n",
      hex: 'declare const cn: (...names: ReadonlyArray<string>) => string;\nexport const c = cn("p-2", "hover:bg-[#ffffff]");\n',
      oklch: 'export const styles = { buttonClassName: "dark:ring-[oklch(0.5_0.1_20)]" };\n',
    };
    const passes = {
      tokens: 'export const C = () => <p className="bg-background text-muted-foreground" />;\n',
      transition:
        'export const C = () => <p className="transition-[color,box-shadow] text-destructive/80 text-[13px]" />;\n',
      otherAttribute: 'export const C = () => <p data-testid="bg-red-500" />;\n',
      prose: 'export const example = "Example: bg-red-500";\n',
    };
    const inLibrary = {
      colour: 'export const c = cn("bg-black/30");\ndeclare function cn(name: string): string;\n',
    };

    const { output } = lintPlanted({
      ...plantedCases(colourFile, { ...fails, ...passes }),
      ...plantedCases(libraryFile, inLibrary),
    });

    expectRule(output, "token-colours-only", colourFile, { fails, passes });
    expectRule(output, "token-colours-only", libraryFile, { fails: {}, passes: inLibrary });
  });

  it("passes this working tree", () => {
    const { output, status } = lint(copyOfWorkingTree());

    expect(status, output).toBe(0);
  });
});

const installCheck = (folder: string) => {
  const run = spawnSync(process.execPath, ["scripts/check-install.ts"], {
    cwd: folder,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the install check", { timeout: 60_000 }, () => {
  it("fails a checkout whose node_modules links to another checkout's packages, and passes this working tree", () => {
    const linked = installCheck(copyOfWorkingTree());
    const own = installCheck(repo);

    const manifest: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

    expect(manifest).toMatchObject({
      scripts: { "check:static": expect.stringMatching(/^node scripts\/check-install\.ts && /u) },
    });
    expect(linked.output).toContain("rm node_modules && pnpm install");
    expect(linked.status).not.toBe(0);
    expect(own.status, own.output).toBe(0);
  });
});

const git = (copy: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  spawnSync("git", args, {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: childTimeoutMillis,
  });

// Installing also installs the hooks, so its first commit already runs them.
const repositoryOfWorkingTree = (): string => {
  const copy = filesOfWorkingTree();
  git(copy, ["init", "--quiet", "--initial-branch=main"]);
  git(copy, ["config", "user.name", "Check"]);
  git(copy, ["config", "user.email", "check@example.invalid"]);
  const installed = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile"], {
    cwd: copy,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  expect(installed.status, `${installed.stdout}${installed.stderr}`).toBe(0);
  git(copy, ["add", "--all"]);
  const started = git(copy, ["commit", "--quiet", "--message", "Start (#1)"]);
  expect(started.status, `${started.stdout}${started.stderr}`).toBe(0);
  git(copy, ["tag", "start"]);
  return copy;
};

const commit = (
  copy: string,
  files: Record<string, string>,
  options: ReadonlyArray<string> = ["--message", "Change (#1)"],
  env: Record<string, string> = {},
) => {
  plant(copy, files);
  git(copy, ["add", ...Object.keys(files)]);
  const run = git(copy, ["commit", ...options], env);
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

const repositoryForTests = () => {
  const repository = { folder: "" };
  const kept: Array<string> = [];
  beforeAll(() => {
    repository.folder = repositoryOfWorkingTree();
    kept.push(...copies.splice(0));
  }, 300_000);
  afterEach(() => {
    git(repository.folder, ["checkout", "--quiet", "--force", "main"]);
    git(repository.folder, ["reset", "--hard", "--quiet", "start"]);
    git(repository.folder, ["clean", "-d", "--force", "--quiet"]);
  });
  afterAll(() => {
    for (const folder of kept) {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  return repository;
};

const unusedCheck = (copy: string) => {
  const run = spawnSync("pnpm", ["run", "check:unused"], {
    cwd: copy,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

const unusedFile = { "packages/core/src/unused.ts": "export const unused = 1;\n" };

const withLine = (copy: string, file: string, line: string) => ({
  [file]: `${readFileSync(join(copy, file), "utf8")}${line}\n`,
});

describe("the pre-commit hook", { timeout: 120_000 }, () => {
  const repository = repositoryForTests();

  it("formats the staged files and commits them formatted", () => {
    const { output, status } = commit(repository.folder, {
      "packages/core/src/spacing.ts": "export const   spacing=1\n",
    });

    expect(status, output).toBe(0);
    expect(git(repository.folder, ["show", "HEAD:packages/core/src/spacing.ts"]).stdout).toBe(
      "export const spacing = 1;\n",
    );
  });

  it("blocks a commit that breaks a file outside the commit", () => {
    const shapes = git(repository.folder, ["show", "HEAD:packages/core/src/shapes.ts"]).stdout;

    const { output, status } = commit(repository.folder, {
      "packages/core/src/shapes.ts": shapes.replace(
        "export const connectionPath",
        "export const pathOfTheConnection",
      ),
    });

    expect(output).toContain("connectionPath");
    expect(status).not.toBe(0);
  });

  it("runs no tests", () => {
    const { output, status } = commit(repository.folder, {
      "packages/core/src/fails.test.ts":
        'import { expect, it } from "vite-plus/test";\n\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
    });

    expect(status, output).toBe(0);
  });

  it("lets through a file that nothing imports, which knip fails", () => {
    const { output, status } = commit(repository.folder, unusedFile);

    const unused = unusedCheck(repository.folder);

    expect(status, output).toBe(0);
    expect(unused.output).toContain("packages/core/src/unused.ts");
    expect(unused.status).not.toBe(0);
  });
});

// knip never reports an export whose comment carries one of these tags, whatever its
// configuration says; an exception belongs in the configuration, with its reason. Git's
// extended patterns have no word boundary on every platform, so the end is spelled out.
const taggedExports = (folder: string) =>
  spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "--line-number",
      "--extended-regexp",
      "@(public|beta|alias)([^[:alnum:]_-]|$)",
      "--",
      "*.ts",
      "*.tsx",
      "*.js",
      "*.mjs",
      "*.cjs",
      ":!scripts/checks.test.ts",
    ],
    { cwd: folder, encoding: "utf8", timeout: childTimeoutMillis },
  );

describe("the check for unused code", { timeout: 120_000 }, () => {
  // A copy with packages of its own: in a copy that links this working tree's packages, a
  // package's name leads to this working tree's files.
  const repository = repositoryForTests();

  it("is part of pnpm check and not of the static checks the pre-commit hook runs", () => {
    const manifest: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

    expect(manifest).toMatchObject({
      scripts: {
        "check:unused": "knip",
        check: expect.stringContaining("pnpm run check:unused"),
        "check:static": expect.not.stringMatching(/knip|check:unused/),
      },
    });
  });

  it("finds no tag in this working tree that hides an export from knip, and finds a planted one", () => {
    plant(repository.folder, {
      "packages/core/src/tagged.ts": "/** @public */\nexport const tagged = 1;\n",
    });

    const inWorkingTree = taggedExports(repo);
    const planted = taggedExports(repository.folder);

    expect(inWorkingTree.stdout).toBe("");
    expect(inWorkingTree.status, inWorkingTree.stderr).toBe(1);
    expect(planted.stdout).toContain("packages/core/src/tagged.ts");
  });

  it("passes this working tree, with the entry points started by hand", () => {
    const { output, status } = unusedCheck(repository.folder);

    expect(output).not.toContain("live-check.ts");
    expect(output).not.toContain("record.ts");
    expect(status, output).toBe(0);
  });

  it("fails a file that nothing imports", () => {
    plant(repository.folder, unusedFile);

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused files");
    expect(output).toContain("packages/core/src/unused.ts");
    expect(status).not.toBe(0);
  });

  it("fails an export that nothing uses, inside a package and in its listed entry point", () => {
    const inside = "packages/core/src/turns.ts";
    const entryPoint = "packages/ui/src/class-names.ts";
    plant(repository.folder, {
      ...withLine(repository.folder, inside, "export const unusedInside = 1;"),
      ...withLine(repository.folder, entryPoint, "export const unusedInEntryPoint = 1;"),
    });

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused exports");
    expect(output).toMatch(new RegExp(`unusedInside\\s+${inside}`));
    expect(output).toMatch(new RegExp(`unusedInEntryPoint\\s+${entryPoint}`));
    expect(status).not.toBe(0);
  });

  it("fails a dependency that nothing uses", () => {
    const manifestFile = "packages/ui/package.json";
    const manifest = readFileSync(join(repository.folder, manifestFile), "utf8");
    plant(repository.folder, {
      [manifestFile]: manifest.replace(
        '"dependencies": {',
        '"dependencies": {\n    "zod": "4.6.7",',
      ),
    });

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused dependencies");
    expect(output).toMatch(new RegExp(`zod\\s+${manifestFile}`));
    expect(status).not.toBe(0);
  });
});

describe("the commit-msg hook", { timeout: 120_000 }, () => {
  const repository = repositoryForTests();
  const change = { "packages/core/src/spacing.ts": "export const spacing = 1;\n" };
  // A commit whose message is written in the editor, which Git hands over with its comment
  // lines and, with `--verbose`, the scissors line and the diff below it.
  const commitEdited = (
    message: string,
    files: Record<string, string>,
    options: ReadonlyArray<string> = [],
  ) => {
    plant(repository.folder, { ".message": message });
    // The editor `true` leaves the message as it is.
    return commit(
      repository.folder,
      files,
      ["--edit", "--file", ".message", "--cleanup=strip", ...options],
      { GIT_EDITOR: "true" },
    );
  };

  it("rejects a message that names no ticket, and says what is missing", () => {
    const { output, status } = commit(repository.folder, change, [
      "--message",
      "Change the spacing",
    ]);

    expect(output).toContain("names no ticket");
    expect(output).toContain("No ticket: <why>");
    expect(status).not.toBe(0);
    expect(git(repository.folder, ["log", "--format=%s", "-1"]).stdout).toBe("Start (#1)\n");
  });

  it("accepts a message with the ticket's number or a line that says why there is none", () => {
    const numbered = commit(repository.folder, change, [
      "--message",
      "Change the spacing, for the first vertical slice (#12)",
    ]);
    const unticketed = commit(
      repository.folder,
      { "packages/core/src/spacing.ts": "export const spacing = 2;\n" },
      ["--message", "Change the spacing\n\nNo ticket: a typo in a comment"],
    );

    expect(numbered.status, numbered.output).toBe(0);
    expect(unticketed.status, unticketed.output).toBe(0);
    expect(git(repository.folder, ["status", "--porcelain"]).stdout).toBe("");
  });

  it("rejects a message whose only number is in a comment line or below the scissors line", () => {
    const inComment = commitEdited("Change the spacing\n\n# for #12\n", change);
    // With `--verbose`, the change's diff with the number goes below the scissors line.
    const belowScissors = commitEdited(
      "Change the spacing\n",
      { "packages/core/src/spacing.ts": "// for #12\nexport const spacing = 1;\n" },
      ["--verbose"],
    );

    expect(inComment.output).toContain("names no ticket");
    expect(inComment.status).not.toBe(0);
    expect(belowScissors.output).toContain("names no ticket");
    expect(belowScissors.status).not.toBe(0);
  });

  it("reads Git's comment string and its exact scissors line", () => {
    git(repository.folder, ["config", "core.commentString", "//"]);
    const inComment = commitEdited("Change the spacing\n\n// for #12\n", change);
    git(repository.folder, ["config", "--unset", "core.commentString"]);
    const likeScissors = commitEdited("Change the spacing\n# - >8 -\nFor #12\n", change);

    expect(inComment.output).toContain("names no ticket");
    expect(inComment.status).not.toBe(0);
    expect(likeScissors.status, likeScissors.output).toBe(0);
  });

  it("rejects a message that says slice without vertical, by the records' pattern", () => {
    const { output, status } = commit(repository.folder, change, [
      "--message",
      "Build the next slice (#12)",
    ]);

    expect(output).toContain('write "vertical slice"');
    expect(status).not.toBe(0);
  });

  it("runs in a new Git worktree once pnpm install ran there", () => {
    const worktree = join(mkdtempSync(join(tmpdir(), "dm-bench-checks-")), "worktree");
    copies.push(dirname(worktree));
    git(repository.folder, ["worktree", "add", "--quiet", "-b", "elsewhere", worktree]);
    const installed = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile"], {
      cwd: worktree,
      encoding: "utf8",
      timeout: childTimeoutMillis,
    });

    const { output, status } = commit(worktree, change, ["--message", "Change the spacing"]);

    expect(installed.status, `${installed.stdout}${installed.stderr}`).toBe(0);
    expect(output).toContain("names no ticket");
    expect(status).not.toBe(0);
    git(repository.folder, ["worktree", "remove", "--force", worktree]);
  });

  it("holds Git's own messages for a merge and a revert to the same rule", () => {
    git(repository.folder, ["checkout", "--quiet", "-b", "side"]);
    const onSide = commit(repository.folder, change, [
      "--message",
      "Change the spacing\n\nNo ticket: a planted change",
    ]);
    git(repository.folder, ["checkout", "--quiet", "main"]);
    const merged = git(repository.folder, ["merge", "--no-ff", "--no-edit", "side"]);
    git(repository.folder, ["merge", "--abort"]);
    // Git's revert commits without the hook; its message meets the hook where the revert is
    // committed by `git commit`, as after a conflict.
    git(repository.folder, ["checkout", "--quiet", "side"]);
    git(repository.folder, ["revert", "--no-commit", "HEAD"]);
    const reverted = git(repository.folder, ["commit", "--no-edit"]);

    expect(onSide.status, onSide.output).toBe(0);
    expect(`${merged.stdout}${merged.stderr}`).toContain("names no ticket");
    expect(merged.status).not.toBe(0);
    expect(`${reverted.stdout}${reverted.stderr}`).toContain("names no ticket");
    expect(reverted.status).not.toBe(0);
  });
});
