import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  childTimeoutMillis,
  copyWithLinkedPackages,
  plant,
  repo,
  withLine,
} from "./test-support/working-tree-copies.ts";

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
    const copy = copyWithLinkedPackages();
    twoModules(copy);
    programWithModules(copy);

    const { output, status } = importCheck(copy);

    expect(output).toContain("no import rule broken");
    expect(status).toBe(0);
  });

  it("passes an import from one Module into another through its listed entry points", () => {
    const copy = copyWithLinkedPackages();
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
    const byName = copyWithLinkedPackages();
    twoModules(byName);
    plant(byName, {
      ...secret,
      "modules/alpha/src/index.ts":
        'export { secret as alpha } from "@dm-bench/beta/src/secret.ts";\n',
    });
    const byPath = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const byName = copyWithLinkedPackages();
    plant(byName, {
      "programs/host/src/deep.ts": 'export { Projects } from "@dm-bench/core/src/projects.ts";\n',
    });
    const byPath = copyWithLinkedPackages();
    plant(byPath, {
      "programs/host/src/deep.ts":
        'export { Projects } from "../../../packages/core/src/projects.ts";\n',
    });

    const fromScripts = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const program = copyWithLinkedPackages();
    plant(program, { "programs/host/src/window.ts": 'import "electron";\n' });
    const coreHostHalf = copyWithLinkedPackages();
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
    const ofModule = copyWithLinkedPackages();
    twoModules(ofModule);
    plant(ofModule, {
      "programs/shell/src/probe.ts":
        'export { alpha } from "../../../modules/alpha/src/index.ts";\n',
    });
    const ofProgram = copyWithLinkedPackages();
    plant(ofProgram, {
      "programs/shell/src/probe.ts": 'export { hostModules } from "../../host/src/modules.ts";\n',
    });
    // By path: in a copy, the Core's name leads to this working tree's Core.
    const ofHostHalf = copyWithLinkedPackages();
    plant(ofHostHalf, {
      "programs/shell/src/relay.ts":
        'export { startHost } from "../../../packages/core/src/host.ts";\n',
      "programs/shell/src/probe.ts": 'export { startHost } from "./relay.ts";\n',
    });

    // A Host-only part of the Core, reached through the Core's Client half.
    const throughClientHalf = copyWithLinkedPackages();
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
    const direct = copyWithLinkedPackages();
    plant(direct, {
      "packages/core/src/client/held.ts":
        'import { useState } from "react";\nexport const held = useState;\n',
    });
    const throughAnother = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const direct = copyWithLinkedPackages();
    plant(direct, {
      "packages/core/src/frame/probe.ts": 'export { Projects } from "../projects.ts";\n',
    });
    const throughShared = copyWithLinkedPackages();
    plant(throughShared, {
      "packages/core/src/shapes/relay.ts": 'export { Projects } from "../projects.ts";\n',
      "packages/core/src/client/probe.ts": 'export { Projects } from "../shapes/relay.ts";\n',
    });
    const ofProgram = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();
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
    const ofReact = copyWithLinkedPackages();
    plant(ofReact, {
      "packages/core/src/hooks-probe.ts": 'export { useState } from "react";\n',
      ...withLine(
        ofReact,
        "packages/core/src/projects.ts",
        'export { useState } from "./hooks-probe.ts";',
      ),
    });
    const ofFrame = copyWithLinkedPackages();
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
    const copy = copyWithLinkedPackages();

    const { output, status } = importCheck(copy, {
      NODE_OPTIONS: `--import ${new URL("fixtures/hide-typescript.mjs", import.meta.url).href}`,
    });

    expect(output).toContain("compiler");
    expect(status).not.toBe(0);
  });
});
