import { defineRule } from "vite-plus/lint/plugins";
import type { Comment, ESTree, SourceCode } from "vite-plus/lint/plugins";

import { exportedNames, isDeclaration, ownNames } from "../declaration-names.ts";
import { hasPublicExports, isPublicExport } from "../public-exports.ts";

const directive =
  /^\s*(?:(?:oxlint|eslint)-(?:disable|enable)(?:-next-line|-line)?|@ts-expect-error|@vite-ignore|[#@]__PURE__)(?![\w-])|^\/\s*<reference\s/u;
const citation = /https?:\/\/\S|\bADRs? \d{4}\b|(?<![\w&])#\d+\b/u;

const url = /https?:\/\/\S+/gu;
const localReference = /\breferences\//u;

const namesLocalReference = (comment: Comment): boolean =>
  localReference.test(comment.value.replaceAll(url, ""));

const functionTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const declarationTypes = new Set([
  "ExportDefaultDeclaration",
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);
const memberTypes = new Set([
  "TSPropertySignature",
  "TSMethodSignature",
  "TSIndexSignature",
  "TSCallSignatureDeclaration",
  "TSConstructSignatureDeclaration",
  "PropertyDefinition",
  "MethodDefinition",
  "AccessorProperty",
  "Property",
  "TSEnumMember",
]);

const entryTypes = new Set(["ObjectExpression", "CallExpression"]);

const isEntry = (node: ESTree.Node): boolean =>
  entryTypes.has(node.type) &&
  (node.parent?.type === "ArrayExpression" ||
    (node.parent?.type === "CallExpression" && node.parent.callee !== node));

const isContract = (node: ESTree.Node): boolean =>
  declarationTypes.has(node.type) ||
  (node.type === "ExportNamedDeclaration" && node.declaration !== null) ||
  exportedNames(node).length > 0;

const isPrivateMember = (node: ESTree.Node): boolean =>
  (node.type === "MethodDefinition" || node.type === "PropertyDefinition") &&
  (node.key.type === "PrivateIdentifier" || node.accessibility === "private");

const isFunctionBody = (node: ESTree.Node): boolean =>
  node.parent !== null &&
  functionTypes.has(node.parent.type) &&
  "body" in node.parent &&
  node.parent.body === node;

const outermostStartingAt = (deepest: ESTree.Node, start: number): ESTree.Node => {
  let node = deepest;
  while (node.parent !== null && node.parent.type !== "Program" && node.parent.range[0] === start) {
    node = node.parent;
  }
  return node;
};

const insideAContract = (node: ESTree.Node): boolean => {
  let contract = false;
  for (let current: ESTree.Node | null = node; current !== null; current = current.parent) {
    if (isFunctionBody(current) || isPrivateMember(current)) {
      return false;
    }
    contract ||= isContract(current);
  }
  return contract;
};

const isJsDoc = (comment: Comment): boolean =>
  comment.type === "Block" && comment.value.startsWith("*");

const documentedBy = (comment: Comment, sourceCode: SourceCode): ESTree.Node | undefined => {
  const next = sourceCode.getTokenAfter(comment);
  const deepest = next === null ? null : sourceCode.getNodeByRangeIndex(next.range[0]);
  return next === null || deepest === null
    ? undefined
    : outermostStartingAt(deepest, next.range[0]);
};

const walksItsOwnNames = (comment: Comment, declaration: ESTree.Node): boolean => {
  const own = ownNames(declaration);
  const named = [...comment.value.matchAll(/`([^`]+)`/gu)].map(
    ([, quoted]) =>
      own.find(({ name }) => name === quoted) ??
      own.find(({ isHashPrivate, name }) => isHashPrivate && name === `#${quoted}`),
  );
  return new Set(named.flatMap((found) => found?.name ?? [])).size > 1;
};

const isPublicDeclaration = (declaration: ESTree.Node, file: string): boolean => {
  const names = exportedNames(declaration);
  const isKeptType =
    names.length === 0 &&
    declarationTypes.has(declaration.type) &&
    declaration.parent?.type === "Program";
  return isKeptType ? hasPublicExports(file) : names.some((name) => isPublicExport(file, name));
};

const isFileHeader = (
  comment: Comment,
  sourceCode: SourceCode,
  documented: ESTree.Node | undefined,
): boolean => {
  const next = sourceCode.getTokenAfter(comment, { includeComments: true });
  const standsApart =
    next === null || /\n\s*\n/u.test(sourceCode.text.slice(comment.range[1], next.range[0]));
  return (
    sourceCode.getTokenBefore(comment) === null &&
    (standsApart || documented === undefined || !isDeclaration(documented))
  );
};

const internalJsDoc =
  "JSDoc documents a declaration that its package's `exports` reach, or a member of an exported declaration or a type: give this a name that says it, or make an outside fact a `//` comment that cites its URL, ADR or #issue.";

const walkingJsDoc =
  "This JSDoc names two or more of the declaration's own parameters or fields: give a field that needs a word its own JSDoc, and say here only what the signature cannot.";

const jsDocProblem = (
  comment: Comment,
  sourceCode: SourceCode,
  file: string,
): string | undefined => {
  const documented = documentedBy(comment, sourceCode);
  if (citation.test(comment.value) && isFileHeader(comment, sourceCode, documented)) {
    return undefined;
  }
  if (documented === undefined) {
    return internalJsDoc;
  }
  if (isContract(documented)) {
    if (!isPublicDeclaration(documented, file)) {
      return internalJsDoc;
    }
    return walksItsOwnNames(comment, documented) ? walkingJsDoc : undefined;
  }
  const isMember = memberTypes.has(documented.type) || isEntry(documented);
  return isMember && insideAContract(documented) ? undefined : internalJsDoc;
};

const runsOfLineComments = (comments: ReadonlyArray<Comment>, text: string) => {
  const runs = new Map<Comment, ReadonlyArray<Comment>>();
  let run: Array<Comment> = [];
  comments.forEach((comment, index) => {
    const previous = comments[index - 1];
    const continues =
      comment.type === "Line" &&
      previous?.type === "Line" &&
      previous.loc.end.line + 1 === comment.loc.start.line &&
      text.slice(previous.range[1], comment.range[0]).trim() === "";
    run = continues ? run : [];
    run.push(comment);
    runs.set(comment, run);
  });
  return runs;
};

const isDirectiveOrCited = (comment: Comment, run: ReadonlyArray<Comment>): boolean =>
  comment.type === "Shebang" ||
  directive.test(comment.value) ||
  run.some((line) => citation.test(line.value));

const plainProblem = (comment: Comment, run: ReadonlyArray<Comment>): string | undefined =>
  isDirectiveOrCited(comment, run)
    ? undefined
    : "Say it in code (a name, a type, a test), or cite the outside fact this comment records: its URL, ADR or #issue.";

const longest = 3;

const isBare = (line: string | undefined): boolean => line?.trim().replace(/^\*$/u, "") === "";

const lineBreak = /\r\n|[\n\r\u2028\u2029]/u;

const blockLines = (comment: Comment): number => {
  const lines = comment.value.split(lineBreak);
  const opener = lines.length > 1 && isBare(lines[0]) ? 1 : 0;
  const closer = lines.length > 1 && isBare(lines.at(-1)) ? 1 : 0;
  return lines.length - opener - closer;
};

const tooLong = (comment: Comment, run: ReadonlyArray<Comment>): boolean => {
  if (comment.type === "Block") {
    return blockLines(comment) > longest;
  }
  return comment.type === "Line" && comment === run[longest];
};

export const restrictedComments = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Allows only directives, cited comments and JSDoc on contracts." },
  },
  create: (context) => ({
    Program: () => {
      const { sourceCode } = context;
      const comments = sourceCode.getAllComments();
      const runs = runsOfLineComments(comments, sourceCode.text);
      for (const comment of comments) {
        const run = runs.get(comment) ?? [comment];
        if (tooLong(comment, run)) {
          context.report({
            loc: comment.loc,
            message: `A comment holds at most ${longest} lines, and a run of \`//\` lines as many: keep the fact and its source, and say the rest in code.`,
          });
        }
        if (namesLocalReference(comment)) {
          context.report({
            loc: comment.loc,
            message:
              "A path under `references/` exists on one machine and its lines move: say the fact, and cite the #issue that holds the path.",
          });
        }
        const problem = isJsDoc(comment)
          ? jsDocProblem(comment, sourceCode, context.filename)
          : plainProblem(comment, run);
        if (problem !== undefined) {
          context.report({ loc: comment.loc, message: problem });
        }
      }
    },
  }),
});
