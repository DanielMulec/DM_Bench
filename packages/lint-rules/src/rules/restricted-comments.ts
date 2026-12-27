import { defineRule } from "vite-plus/lint/plugins";
import type { Comment, ESTree, SourceCode } from "vite-plus/lint/plugins";

const directive =
  /^\s*(?:(?:oxlint|eslint)-(?:disable|enable)|@ts-expect-error|@vite-ignore|[#@]__PURE__)|^\/\s*<reference\s/u;
const anchor = /https?:\/\/\S|\bADRs? \d{4}\b|(?<![\w&])#\d+\b/u;

const functionTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const contractTypes = new Set([
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);

const isFunctionBody = (node: ESTree.Node): boolean =>
  node.parent !== null &&
  functionTypes.has(node.parent.type) &&
  "body" in node.parent &&
  node.parent.body === node;

const isPrivateMember = (node: ESTree.Node): boolean =>
  (node.type === "MethodDefinition" || node.type === "PropertyDefinition") &&
  (node.key.type === "PrivateIdentifier" || node.accessibility === "private");

const documentsAContract = (deepest: ESTree.Node | null): boolean => {
  let contract = false;
  for (let node = deepest; node !== null; node = node.parent) {
    if (isFunctionBody(node) || isPrivateMember(node)) {
      return false;
    }
    contract ||= contractTypes.has(node.type);
  }
  return contract;
};

const isJsDoc = (comment: Comment): boolean =>
  comment.type === "Block" && comment.value.startsWith("*");

const jsDocOnAContract = (comment: Comment, sourceCode: SourceCode): boolean => {
  const next = sourceCode.getTokenAfter(comment);
  return next !== null && documentsAContract(sourceCode.getNodeByRangeIndex(next.range[0]));
};

const allowed = (comment: Comment, sourceCode: SourceCode): boolean => {
  if (comment.type === "Shebang" || anchor.test(comment.value)) {
    return true;
  }
  return isJsDoc(comment) ? jsDocOnAContract(comment, sourceCode) : directive.test(comment.value);
};

/**
 * Code is DM Bench's memory: a comment says only what code cannot. A line comment, or a block
 * comment that is no JSDoc, holds a directive for a tool (a lint switch-off, `/// <reference>`, `@ts-expect-error`,
 * `@vite-ignore`, `#__PURE__`) or cites the outside fact it records: a URL, an ADR or a
 * `#<issue>`. A JSDoc comment documents an exported declaration, a type declaration or one of
 * their members, outside every function body and private member; anywhere else, a file's
 * header included, it too needs its citation.
 */
export const restrictedComments = defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Allows only directives, cited comments and JSDoc on contracts." },
  },
  create: (context) => ({
    Program: () => {
      const { sourceCode } = context;
      for (const comment of sourceCode.getAllComments()) {
        if (allowed(comment, sourceCode)) {
          continue;
        }
        context.report({
          loc: comment.loc,
          message: isJsDoc(comment)
            ? "JSDoc documents an exported contract or a type: give this a name that says it, or cite the outside fact's URL, ADR or #issue."
            : "Say it in code (a name, a type, a test), or cite the outside fact this comment records: its URL, ADR or #issue.",
        });
      }
    },
  }),
});
