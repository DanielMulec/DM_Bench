// The import rules of DM Bench, checked by `node scripts/check-imports.ts`.
//
// Folders: packages/ holds the Core and shared libraries, modules/ holds the Modules (a
// Harness Adapter's folder starts with `harness-`), programs/ holds the program packages
// with their registering lists.

const electron = String.raw`^electron$|(^|/)node_modules/electron/`;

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
      comment: "A Module is imported only by the one list that registers the Modules of a program.",
      severity: "error",
      from: { pathNot: String.raw`^programs/[^/]+/src/modules\.ts$|^modules/` },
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
      name: "no-electron-in-host",
      comment:
        "The Host program, the Core's Host half and a Harness Adapter never use Electron, so that the Host runs without the Shell (ADR 0005).",
      severity: "error",
      from: {
        path: String.raw`^(programs/host/|packages/core/src/host\.ts$|modules/harness-[^/]+/)`,
      },
      to: { path: electron, reachable: true },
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
