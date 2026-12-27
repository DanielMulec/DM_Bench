import { defineRule } from "vite-plus/lint/plugins";
import type { Comment, ESTree, SourceCode } from "vite-plus/lint/plugins";

const directive =
  /^\s*(?:(?:oxlint|eslint)-(?:disable|enable)(?:-next-line|-line)?|@ts-expect-error|@vite-ignore|[#@]__PURE__)(?![\w-])|^\/\s*<reference\s/u;
const citation = /https?:\/\/\S|\bADRs? \d{4}\b|(?<![\w&])#\d+\b/u;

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

/**
 * Code is DM Bench's memory: a comment says only what code cannot. A line comment, or a block
 * comment that is no JSDoc, holds a directive for a tool (a lint switch-off, `/// <reference>`,
 * `@ts-expect-error`, `@vite-ignore`, `#__PURE__`) or cites the outside fact it records: a URL,
 * an ADR or a `#<issue>`, once for a run of line comments on lines one after the other. A JSDoc comment documents an exported declaration, a type declaration,
 * one of their members, or an entry of a list they hold (an object or a call in an array or an
 * argument list), outside every function body and private member; a file's header passes only
 * when it cites its source.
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
        if (allowed(comment, sourceCode, runs.get(comment) ?? [comment])) {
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
