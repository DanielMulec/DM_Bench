import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "vite-plus";

const everyName = "*";

type PublicNames = ReadonlyMap<string, ReadonlySet<string>>;

interface Found {
  readonly file: string;
  readonly name: string;
}

const targetsIn = (exported: unknown): ReadonlyArray<string> => {
  if (typeof exported === "string") {
    return [exported];
  }
  return typeof exported === "object" && exported !== null
    ? Object.values(exported).flatMap(targetsIn)
    : [];
};

const entryPointsOf = (folder: string): ReadonlyArray<Found> => {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const exported =
    typeof manifest === "object" && manifest !== null && "exports" in manifest
      ? manifest.exports
      : undefined;
  return targetsIn(exported).map((target) => ({ file: resolve(folder, target), name: everyName }));
};

const passedOnBy = ({ file, name }: Found): ReadonlyArray<Found> => {
  if (!/\.[cm]?[jt]sx?$/u.test(file) || !existsSync(file)) {
    return [];
  }
  const { staticExports } = parseSync(file, readFileSync(file, "utf8")).module;
  return staticExports
    .flatMap(({ entries }) => entries)
    .flatMap(({ exportName, importName, moduleRequest }) => {
      const wholeModule = exportName.name === null && importName.kind === "AllButDefault";
      const asked = name === everyName || wholeModule || exportName.name === name;
      if (!asked || moduleRequest === null || !moduleRequest.value.startsWith(".")) {
        return [];
      }
      const passedOn = wholeModule ? name : (importName.name ?? everyName);
      return [{ file: resolve(dirname(file), moduleRequest.value), name: passedOn }];
    });
};

const publicNamesOf = (folder: string): PublicNames => {
  const names = new Map<string, Set<string>>();
  const waiting = [...entryPointsOf(folder)];
  for (let found = waiting.pop(); found !== undefined; found = waiting.pop()) {
    const known = names.get(found.file) ?? new Set();
    names.set(found.file, known);
    if (!known.has(found.name)) {
      known.add(found.name);
      waiting.push(...passedOnBy(found));
    }
  }
  return names;
};

const packageFolderOf = (file: string): string | undefined => {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (existsSync(join(folder, "package.json"))) {
      return folder;
    }
    if (folder === dirname(folder)) {
      return undefined;
    }
  }
};

const publicNamesByPackage = new Map<string, PublicNames>();

const publicNamesIn = (file: string): ReadonlySet<string> => {
  const path = resolve(file);
  const folder = packageFolderOf(path);
  if (folder === undefined) {
    return new Set();
  }
  const names = publicNamesByPackage.get(folder) ?? publicNamesOf(folder);
  publicNamesByPackage.set(folder, names);
  return names.get(path) ?? new Set();
};

export const isPublicExport = (file: string, name: string): boolean => {
  const names = publicNamesIn(file);
  return names.has(everyName) || names.has(name);
};

export const hasPublicExports = (file: string): boolean => publicNamesIn(file).size > 0;
