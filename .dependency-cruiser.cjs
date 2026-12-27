// The import rules of DM Bench, checked by `node scripts/check-imports.ts`.
//
// Folders: packages/ holds the Core and shared libraries, modules/ holds the Modules (a
// Harness Adapter's folder starts with `harness-`), programs/ holds the program packages
// with their registering lists, and the Shell.

const electron = String.raw`^electron$|(^|/)node_modules/electron/`;

// React and every package that binds to it, such as react-dom, @effect/atom-react and
// @base-ui/react, by a package name that holds the word.
const react = String.raw`(^|/)node_modules/[^/@]*react[^/]*/|(^|/)node_modules/@[^/]+/[^/]*react[^/]*/`;

// The Client's connection and state code: the Core's Client half and a Module's state half,
// each a `client.ts` with the `client/` folder beside it.
const clientState = String.raw`^(packages/core|modules/[^/]+)/src/client(\.ts$|/)`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "module-imports-no-module",
      comment: "A Module never imports another Module (ADR 0010).",
      severity: "error",
      from: { path: "^modules/([^/]+)/" },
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
        "A Module is imported only by the one list that registers the Modules of a program, or by the list that registers the Modules of the program's test Hosts.",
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
        pathNot: String.raw`^packages/core/src/(client\.ts$|client/|shapes\.ts$|texts\.ts$)`,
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
