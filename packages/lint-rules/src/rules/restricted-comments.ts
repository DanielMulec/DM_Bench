import { defineRule } from "vite-plus/lint/plugins";
import type { Comment, ESTree, SourceCode } from "vite-plus/lint/plugins";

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
  (node.type === "ExportNamedDeclaration" && node.declaration !== null);

const isFunctionBody = (node: ESTree.Node): boolean =>
  node.parent !== null &&
  functionTypes.has(node.parent.type) &&
  "body" in node.parent &&
  node.parent.body === node;

const isPrivateMember = (node: ESTree.Node): boolean =>
  (node.type === "MethodDefinition" || node.type === "PropertyDefinition") &&
  (node.key.type === "PrivateIdentifier" || node.accessibility === "private");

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

const documentsAContract = (deepest: ESTree.Node | null, start: number): boolean => {
  if (deepest === null) {
    return false;
  }
  const attached = outermostStartingAt(deepest, start);
  const documentable = isContract(attached) || memberTypes.has(attached.type) || isEntry(attached);
  return documentable && insideAContract(attached);
};

const isJsDoc = (comment: Comment): boolean =>
  comment.type === "Block" && comment.value.startsWith("*");

const jsDocAllowed = (comment: Comment, sourceCode: SourceCode): boolean => {
  const next = sourceCode.getTokenAfter(comment);
  if (
    next !== null &&
    documentsAContract(sourceCode.getNodeByRangeIndex(next.range[0]), next.range[0])
  ) {
    return true;
  }
  const header = sourceCode.getTokenBefore(comment) === null;
  return header && citation.test(comment.value);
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

const allowed = (
  comment: Comment,
  sourceCode: SourceCode,
  run: ReadonlyArray<Comment>,
): boolean => {
  if (comment.type === "Shebang") {
    return true;
  }
  if (isJsDoc(comment)) {
    return jsDocAllowed(comment, sourceCode);
  }
  return directive.test(comment.value) || run.some((line) => citation.test(line.value));
};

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

/**
 * A comment says only what code cannot: a tool's directive, an outside fact with its URL, ADR or
 * #issue, or JSDoc on a contract outside every function body; it holds at most three lines, and no
 * path into the local clones under `references` (#88).
 */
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
        if (allowed(comment, sourceCode, run)) {
          continue;
        }
        context.report({
          loc: comment.loc,
          message: isJsDoc(comment)
            ? "JSDoc documents an exported declaration, a type or a member: give this a name that says it, or make an outside fact a `//` comment that cites its URL, ADR or #issue."
            : "Say it in code (a name, a type, a test), or cite the outside fact this comment records: its URL, ADR or #issue.",
        });
      }
    },
  }),
});
