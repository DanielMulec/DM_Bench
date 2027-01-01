import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "vite-plus";

type ExportSelection =
  | { readonly kind: "all" }
  | { readonly kind: "allButDefault" }
  | { readonly kind: "named"; readonly name: string };

interface ReachedFile {
  readonly file: string;
  readonly selection: ExportSelection;
}

type PublicExports = ReadonlyMap<string, ReadonlyArray<ExportSelection>>;

const named = (name: string): ExportSelection => ({ kind: "named", name });

const covers = (selection: ExportSelection, name: string): boolean => {
  switch (selection.kind) {
    case "all":
      return true;
    case "allButDefault":
      return name !== "default";
    case "named":
      return name === selection.name;
  }
};

const isSame = (one: ExportSelection, other: ExportSelection): boolean =>
  one.kind === other.kind &&
  (one.kind !== "named" || other.kind !== "named" || one.name === other.name);

const throughStar = (selection: ExportSelection): ExportSelection | undefined => {
  if (selection.kind === "named") {
    return selection.name === "default" ? undefined : selection;
  }
  return { kind: "allButDefault" };
};

const targetsIn = (exported: unknown): ReadonlyArray<string> => {
  if (typeof exported === "string") {
    return [exported];
  }
  return typeof exported === "object" && exported !== null
    ? Object.values(exported).flatMap(targetsIn)
    : [];
};

const entryPointsOf = (folder: string): ReadonlyArray<ReachedFile> => {
  const manifest: unknown = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const exported =
    typeof manifest === "object" && manifest !== null && "exports" in manifest
      ? manifest.exports
      : undefined;
  return targetsIn(exported).map((target) => ({
    file: resolve(folder, target),
    selection: { kind: "all" },
  }));
};

const passedOnBy = ({ file, selection }: ReachedFile): ReadonlyArray<ReachedFile> => {
  if (!/\.[cm]?[jt]sx?$/u.test(file) || !existsSync(file)) {
    return [];
  }
  const { staticExports } = parseSync(file, readFileSync(file, "utf8")).module;
  return staticExports
    .flatMap(({ entries }) => entries)
    .flatMap(({ exportName, importName, moduleRequest }) => {
      if (moduleRequest === null || !moduleRequest.value.startsWith(".")) {
        return [];
      }
      const target = resolve(dirname(file), moduleRequest.value);
      if (exportName.name === null) {
        const passedOn = throughStar(selection);
        return passedOn === undefined ? [] : [{ file: target, selection: passedOn }];
      }
      const passedOn: ExportSelection =
        importName.name === null ? { kind: "all" } : named(importName.name);
      return covers(selection, exportName.name) ? [{ file: target, selection: passedOn }] : [];
    });
};

const publicExportsOf = (folder: string): PublicExports => {
  const reached = new Map<string, Array<ExportSelection>>();
  const waiting = [...entryPointsOf(folder)];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    const { file, selection } = next;
    const known = reached.get(file) ?? [];
    reached.set(file, known);
    if (!known.some((other) => isSame(other, selection))) {
      known.push(selection);
      waiting.push(...passedOnBy(next));
    }
  }
  return reached;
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

const publicExportsByPackage = new Map<string, PublicExports>();

const selectionsOf = (file: string): ReadonlyArray<ExportSelection> => {
  const path = resolve(file);
  const folder = packageFolderOf(path);
  if (folder === undefined) {
    return [];
  }
  const reached = publicExportsByPackage.get(folder) ?? publicExportsOf(folder);
  publicExportsByPackage.set(folder, reached);
  return reached.get(path) ?? [];
};

export const isPublicExport = (file: string, name: string): boolean =>
  selectionsOf(file).some((selection) => covers(selection, name));

export const hasPublicExports = (file: string): boolean => selectionsOf(file).length > 0;
