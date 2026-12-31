import { globSync, readFileSync } from "node:fs";
import { stderr, stdout } from "node:process";
import { parseSync } from "vite-plus";

const fewestLines = 4;

interface Source {
  readonly file: string;
  readonly code: string;
}

type Statement = ReturnType<typeof parseSync>["program"]["body"][number];

interface Body {
  readonly name: string;
  readonly node: { readonly start: number; readonly end: number };
}

const declaredBy = (statement: Statement) =>
  statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;

const bodiesIn = (statement: Statement): ReadonlyArray<Body> => {
  const declared = declaredBy(statement);
  if (declared?.type === "FunctionDeclaration") {
    const { body, id } = declared;
    return body === null ? [] : [{ name: id?.name ?? "default", node: body }];
  }
  if (declared?.type !== "VariableDeclaration") {
    return [];
  }
  return declared.declarations.flatMap(({ id, init }) => {
    const values = init?.type === "CallExpression" ? init.arguments : [init];
    const body = values.flatMap((value) =>
      value?.type === "ArrowFunctionExpression" || value?.type === "FunctionExpression"
        ? [value.body]
        : [],
    )[0];
    return body === null || body === undefined
      ? []
      : [{ name: id.type === "Identifier" ? id.name : "", node: body }];
  });
};

const syntaxOf = (node: Body["node"]): string =>
  JSON.stringify(node, (key, value: unknown) => {
    if (key === "start" || key === "end") {
      return undefined;
    }
    return typeof value === "bigint" ? String(value) : value;
  });

const helpersIn = ({ code, file }: Source) =>
  parseSync(file, code).program.body.flatMap((statement) =>
    bodiesIn(statement).flatMap(({ name, node }) => {
      const line = code.slice(0, node.start).split("\n").length;
      return code.slice(node.start, node.end).split("\n").length < fewestLines
        ? []
        : [{ file, place: `${file}:${line} ${name}`, syntax: syntaxOf(node) }];
    }),
  );

/**
 * The places of each function body of four lines or more that stands in several of the files, at
 * their top level, however it is laid out; also the body of a function handed to a call, as to
 * `Effect.fnUntraced`.
 */
export const duplicateHelpers = (
  sources: ReadonlyArray<Source>,
): ReadonlyArray<ReadonlyArray<string>> =>
  [...Map.groupBy(sources.flatMap(helpersIn), ({ syntax }) => syntax).values()].flatMap((same) =>
    new Set(same.map(({ file }) => file)).size > 1 ? [same.map(({ place }) => place)] : [],
  );

const testFiles = () =>
  globSync(
    [
      "{packages,modules,programs,scripts}/**/*.test.{ts,tsx}",
      "{packages,modules,programs,scripts}/**/test-support/**/*.{ts,tsx}",
    ],
    { exclude: (name) => name === "node_modules" },
  ).toSorted();

if (import.meta.main) {
  const files = testFiles();
  const duplicates = duplicateHelpers(
    files.map((file) => ({ file, code: readFileSync(file, "utf8") })),
  );
  for (const places of duplicates) {
    stderr.write(`error: the same helper in several test files:\n  ${places.join("\n  ")}\n`);
  }
  if (files.length === 0 || duplicates.length > 0) {
    stderr.write(
      files.length === 0
        ? "The check found no test files: run it from the repository's root.\n"
        : `${duplicates.length} test helpers are copied: move each to a \`test-support\` module and import it.\n`,
    );
    process.exit(1);
  }
  stdout.write(`The check found no test helper copied, in ${files.length} files.\n`);
}
