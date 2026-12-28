import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { isAbsolute, join, relative } from "node:path";
import { stderr, stdout } from "node:process";
import { parseArgs } from "node:util";
import { build } from "vite-plus";

import { builtAppFiles } from "./parts.ts";
import { versionOfPackage } from "./version-stamp.ts";

const shellFolder = join(import.meta.dirname, "..");
const checkout = join(shellFolder, "../..");
const windowFolder = join(checkout, "programs/window");
const hostProgram = join(checkout, "programs/host/src/main.ts");
const { values } = parseArgs({ options: { output: { type: "string" } }, strict: true });
if (
  values.output !== undefined &&
  (!isAbsolute(values.output) || lstatSync(values.output, { throwIfNoEntry: false }) !== undefined)
) {
  stderr.write(
    `Name a folder to build into that is not there yet, by an absolute path, not ${values.output}.\n`,
  );
  process.exit(2);
}
const appFolder = values.output ?? join(checkout, "dist/app");

const nodeBuiltins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

const bundleInOneFile = async (
  entry: string,
  fileName: string,
  external: ReadonlyArray<string>,
) => {
  const built = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      ssr: entry,
      outDir: appFolder,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rolldownOptions: {
        external: [...external],
        output: { format: "es", entryFileNames: fileName, codeSplitting: false },
      },
    },
    ssr: { noExternal: true, target: "node" },
  });
  const chunks = (Array.isArray(built) ? built : [built])
    .flatMap((result) => ("output" in result ? result.output : []))
    .filter((part) => part.type === "chunk");
  const leftOut = chunks
    .flatMap(({ imports, dynamicImports }) => [...imports, ...dynamicImports])
    .filter((id) => !nodeBuiltins.has(id) && !external.includes(id));
  if (chunks.length !== 1 || leftOut.length > 0) {
    throw new Error(
      `The bundle ${fileName} is not one file with every dependency in it: ${chunks.length} files, ` +
        `importing ${leftOut.join(", ") || "nothing else"}.`,
    );
  }
};

const foldersNamed = (folder: string, name: string): ReadonlyArray<string> =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isDirectory() && entry.name === name)
    .map((entry) => join(entry.parentPath, entry.name));

rmSync(appFolder, { recursive: true, force: true });
mkdirSync(appFolder, { recursive: true });
await build({
  root: windowFolder,
  configFile: join(windowFolder, "vite.config.ts"),
  logLevel: "warn",
  build: { outDir: join(appFolder, builtAppFiles.interfaceBuild), emptyOutDir: true },
});
await build({
  root: shellFolder,
  configFile: join(shellFolder, "vite.config.ts"),
  logLevel: "warn",
  build: { outDir: appFolder, emptyOutDir: false },
});
await bundleInOneFile(join(shellFolder, "src/built-main.ts"), builtAppFiles.shell, ["electron"]);
await bundleInOneFile(hostProgram, builtAppFiles.hostProgram, []);
writeFileSync(
  join(appFolder, "package.json"),
  `${JSON.stringify(
    {
      name: "dm-bench",
      version: versionOfPackage(join(checkout, "package.json")),
      private: true,
      type: "module",
      main: builtAppFiles.shell,
    },
    null,
    2,
  )}\n`,
);

const missing = Object.values(builtAppFiles).filter((file) => !existsSync(join(appFolder, file)));
const installed = foldersNamed(appFolder, "node_modules");
if (missing.length > 0 || installed.length > 0) {
  throw new Error(
    `The built app in ${appFolder} is incomplete: missing ${missing.join(", ") || "nothing"}, ` +
      `node_modules in ${installed.map((folder) => relative(appFolder, folder)).join(", ") || "none"}.`,
  );
}
stdout.write(`DM Bench built into ${appFolder}\n`);
