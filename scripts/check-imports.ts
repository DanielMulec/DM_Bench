/**
 * The import check: runs dependency-cruiser over the workspace and fails when an import
 * rule is broken, or when dependency-cruiser checked fewer files than there are, which is
 * what happens when its compiler, the `typescript` package, is missing: it then checks no
 * file and reports success.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { stderr, stdout } from "node:process";

const roots = ["packages", "modules", "programs", "scripts"].filter((root) => existsSync(root));
const isSource = (file: string) => /\.(?:ts|tsx)$/u.test(file) && !file.endsWith(".d.ts");

const sourcesUnder = (folder: string): Array<string> =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sourcesUnder(path);
    }
    return isSource(entry.name) ? [relative(".", path)] : [];
  });

interface CruiseResult {
  readonly modules: ReadonlyArray<{ readonly source: string }>;
  readonly summary: {
    readonly violations: ReadonlyArray<{
      readonly rule: { readonly name: string };
      readonly from: string;
      readonly to: string;
      readonly cycle?: ReadonlyArray<{ readonly name: string }>;
    }>;
  };
}

const fail = (message: string): never => {
  stderr.write(`${message}\n`);
  process.exit(1);
};

const compilerFound = (): boolean => {
  try {
    import.meta.resolve("typescript");
    return true;
  } catch {
    return false;
  }
};

if (!compilerFound()) {
  fail(
    "The import check cannot run: dependency-cruiser's compiler, the `typescript` package, is missing.",
  );
}

const cruiser = join(realpathSync("node_modules/dependency-cruiser"), "bin/dependency-cruiser.mjs");
const run = spawnSync(
  process.execPath,
  [
    cruiser,
    ...roots,
    "--config",
    ".dependency-cruiser.cjs",
    "--output-type",
    "json",
    "--no-progress",
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (run.status === null || run.stdout.length === 0) {
  fail(`dependency-cruiser did not run:\n${run.stderr}`);
}
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- dependency-cruiser's JSON output has this shape
const result = JSON.parse(run.stdout) as CruiseResult;

const expected = roots.flatMap((root) => sourcesUnder(root));
const cruised = new Set(result.modules.map((module) => module.source));
const missed = expected.filter((file) => !cruised.has(file));
if (missed.length > 0) {
  fail(
    `dependency-cruiser checked ${expected.length - missed.length} of ${expected.length} files; ` +
      `its compiler, the \`typescript\` package, may be missing. Not checked: ${missed.join(", ")}`,
  );
}

const violations = result.summary.violations;
for (const violation of violations) {
  const path = violation.cycle?.map((step) => step.name).join(" → ") ?? violation.to;
  stderr.write(`error ${violation.rule.name}: ${violation.from} → ${path}\n`);
}
if (violations.length > 0) {
  fail(`${violations.length} import rules broken, in ${expected.length} files.`);
}
stdout.write(`The import check found no import rule broken, in ${expected.length} files.\n`);
