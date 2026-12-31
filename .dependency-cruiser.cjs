// The import rules of DM Bench, checked by `node scripts/check-imports.ts`.
//
// Folders: packages/ holds the Core and shared libraries, modules/ holds the Modules (a
// Harness Adapter's folder starts with `harness-`), programs/ holds the program packages
// with their registering lists, and the Shell.

// oxlint-disable-next-line typescript/no-require-imports -- dependency-cruiser loads its configuration as CommonJS
const { builtinModules } = require("node:module");

const electron = String.raw`^electron$|(^|/)node_modules/electron/`;

// Node's own modules, as dependency-cruiser names them: `fs`, `node:fs`, `node:sqlite`.
const nodeModules = `^(node:)?(${builtinModules.join("|")})$`;

// React and every package that binds to it, such as react-dom, @effect/atom-react and
// @base-ui/react, by a package name that holds the word.
const react = String.raw`(^|/)node_modules/[^/@]*react[^/]*/|(^|/)node_modules/@[^/]+/[^/]*react[^/]*/`;

// The Client's connection and state code: the Core's Client half and a Module's state half,
// each a `client.ts` with the `client/` folder beside it.
const clientState = String.raw`^(packages/core|modules/[^/]+)/src/client(\.ts$|/)`;

// The code that runs in the Window's page: the Core's Client half and frame, the shared
// interface library, a Module's state and window halves, and the Window's program.
const windowCode = String.raw`^(packages/core/src/(client|frame)(\.tsx?$|/)|packages/ui/|modules/[^/]+/src/(client|window)(\.tsx?$|/)|programs/window/src/)`;
const testFile = String.raw`\.test\.tsx?$`;

// The code that runs in the Host: the Host program, the Core's Host half and a Harness
// Adapter.
const hostCode = String.raw`^(programs/host/src/|packages/core/src/host\.ts$|modules/harness-[^/]+/src/)`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-module-imports-harness-adapter",
      comment: "No Module imports a Harness Adapter (ADR 0031).",
      severity: "error",
      from: { path: "^modules/([^/]+)/" },
      to: { path: "^modules/harness-", pathNot: "^modules/$1/" },
    },
    {
      name: "harness-adapter-imports-no-module",
      comment: "A Harness Adapter imports no other Module (ADR 0031).",
      severity: "error",
      from: { path: "^modules/(harness-[^/]+)/" },
      to: { path: "^modules/", pathNot: "^modules/$1/" },
    },
    {
      name: "core-imports-no-module-or-program",
      comment: "The Core never imports a Module or a program package.",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^(modules|programs)/" },
    },
    {
      name: "only-registering-lists-import-modules",
      comment:
        "A Module is imported only by the one list that registers the Modules of a program, by the list that registers the Modules of the program's test Hosts, or by another Module other than a Harness Adapter (ADR 0031).",
      severity: "error",
      from: { pathNot: String.raw`^programs/[^/]+/(src|test-support)/modules\.ts$|^modules/` },
      to: { path: "^modules/" },
    },
    {
      name: "modules-import-no-program",
      comment: "A Module never imports a program package.",
      severity: "error",
      from: { path: "^modules/" },
      to: { path: "^programs/" },
    },
    {
      name: "no-import-past-entry-points",
      comment: "A package is imported by its name and through its listed entry points only.",
      severity: "error",
      from: { path: "^((?:packages|modules|programs)/[^/]+)/" },
      to: { dependencyTypes: ["local"], pathNot: "^$1/" },
    },
    {
      name: "no-import-past-entry-points",
      comment: "A script reaches a package by its name too.",
      severity: "error",
      from: { path: "^scripts/" },
      to: { dependencyTypes: ["local"], path: "^(packages|modules|programs)/" },
    },
    {
      name: "no-import-past-entry-points",
      comment: "An import by name past a package's listed entry points cannot be resolved.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, path: "^@dm-bench/" },
    },
    {
      name: "no-unresolvable-import",
      severity: "error",
      from: {},
      to: { couldNotResolve: true, pathNot: "^@dm-bench/" },
    },
    {
      name: "no-cycle",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "client-state-imports-no-react",
      comment:
        "The Client's connection and state code holds no React, also through another file, so that the Phone App reuses it (ADRs 0009 and 0012).",
      severity: "error",
      from: { path: clientState },
      to: { path: react, reachable: true },
    },
    {
      name: "window-code-reaches-no-host-code",
      comment:
        "The code of the Window's page reaches none of the Host's code, also through another file: of the Core only its Client half, its frame, the shapes and the texts, no Harness Adapter, no other program and nothing of Node's runtime, which a browser does not have (ADRs 0005 and 0009).",
      severity: "error",
      from: { path: windowCode, pathNot: testFile },
      to: {
        path: [
          String.raw`^packages/core/src/(?!(client|frame)(\.tsx?$|/)|shapes\.ts$|shapes/|texts\.ts$|texts/)`,
          "^modules/harness-",
          "^programs/(host|shell)/",
          "(^|/)node_modules/@effect/platform-node",
          nodeModules,
        ],
        reachable: true,
      },
    },
    {
      name: "host-code-reaches-no-react",
      comment:
        "The Host's code reaches no React, no shared interface library and no frame of the Window, also through another file, so that the Host runs without an interface (ADR 0005).",
      severity: "error",
      from: { path: hostCode },
      to: {
        path: String.raw`${react}|^packages/ui/|^packages/core/src/frame(\.tsx?$|/)`,
        reachable: true,
      },
    },
    {
      name: "no-electron-in-host",
      comment:
        "The Host program, the Core's Host half and a Harness Adapter never use Electron, so that the Host runs without the Shell (ADR 0005).",
      severity: "error",
      from: {
        path: String.raw`^(programs/host/|packages/core/src/host\.ts$|modules/harness-[^/]+/)`,
      },
      to: { path: electron, reachable: true },
    },
    {
      name: "shell-imports-no-module-or-host",
      comment:
        "The Shell imports no Module, no other program and nothing of the Host's code, also through another file: it starts the Host program as a process and loads the interface build (ADR 0005). Of the Core it reaches only the Client half, for the channel's shape, with the shapes and the interface's texts that half stands on.",
      severity: "error",
      from: { path: "^programs/shell/" },
      to: {
        path: String.raw`^(modules/|programs/(?!shell/)|packages/core/)`,
        pathNot: String.raw`^packages/core/src/(client\.ts$|client/|shapes\.ts$|shapes/|texts\.ts$|texts/)`,
        reachable: true,
      },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
    },
  },
};
