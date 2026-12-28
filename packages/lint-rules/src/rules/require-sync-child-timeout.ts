import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const childProcessModules = new Set(["child_process", "node:child_process"]);

const syncFunctions = new Set(["execFileSync", "spawnSync", "execSync"]);

const unwrapped = (node: ESTree.Node | undefined): ESTree.Node | undefined => {
  let current = node;
  while (
    current?.type === "TSAsExpression" ||
    current?.type === "TSSatisfiesExpression" ||
    current?.type === "TSNonNullExpression" ||
    current?.type === "TSTypeAssertion" ||
    current?.type === "ParenthesizedExpression"
  ) {
    current = current.expression;
  }
  return current;
};

const isNothing = (node: ESTree.Node | undefined): boolean =>
  node === undefined ||
  (node.type === "Identifier" && node.name === "undefined") ||
  (node.type === "Literal" && node.value === null);

const memberName = (member: ESTree.MemberExpression): string | undefined => {
  if (!member.computed && member.property.type === "Identifier") {
    return member.property.name;
  }
  return member.property.type === "Literal" && typeof member.property.value === "string"
    ? member.property.value
    : undefined;
};

const optionsOf = (name: string, call: ESTree.CallExpression): ESTree.Node | undefined => {
  const [, second, third] = call.arguments.map(unwrapped);
  if (name === "execSync") {
    return second;
  }
  if (third !== undefined) {
    return third;
  }
  return second?.type === "ArrayExpression" ? undefined : second;
};

const isTimeoutKey = (property: ESTree.ObjectPropertyKind): property is ESTree.ObjectProperty =>
  property.type === "Property" &&
  property.kind === "init" &&
  ((!property.computed && property.key.type === "Identifier" && property.key.name === "timeout") ||
    (property.key.type === "Literal" && property.key.value === "timeout"));

const isBounded = (options: ESTree.Node | undefined): boolean => {
  if (isNothing(options)) {
    return false;
  }
  if (options?.type !== "ObjectExpression") {
    return true;
  }
  const timeout = options.properties.find(isTimeoutKey);
  if (timeout === undefined) {
    return options.properties.some((property) => property.type === "SpreadElement");
  }
  const value = unwrapped(timeout.value);
  return !isNothing(value) && !(value?.type === "Literal" && value.value === 0);
};

type SyncCall = { readonly name: string; readonly callee: ESTree.Node };

/**
 * Each `execFileSync`, `spawnSync` and `execSync` of `node:child_process` is given a `timeout`.
 * Options the rule cannot see into, a variable or a spread, pass.
 */
export const requireSyncChildTimeout = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Requires a `timeout` on every synchronous child process." },
  },
  create: (context) => {
    const referencesOf = (specifier: ESTree.Node) =>
      context.sourceCode
        .getDeclaredVariables(specifier)
        .flatMap((variable) => variable.references.map((reference) => reference.identifier));
    const callsThrough = (
      specifier: ESTree.ImportDeclarationSpecifier,
    ): ReadonlyArray<SyncCall> => {
      if (specifier.type === "ImportSpecifier") {
        const { imported } = specifier;
        const name = imported.type === "Identifier" ? imported.name : String(imported.value);
        return referencesOf(specifier).map((callee): SyncCall => ({ name, callee }));
      }
      return referencesOf(specifier).flatMap(({ parent }): ReadonlyArray<SyncCall> =>
        parent?.type === "MemberExpression"
          ? [{ name: memberName(parent) ?? "", callee: parent }]
          : [],
      );
    };
    return {
      ImportDeclaration: (node) => {
        if (!childProcessModules.has(node.source.value)) {
          return;
        }
        for (const { name, callee } of node.specifiers.flatMap(callsThrough)) {
          const call = callee.parent;
          const unbounded =
            syncFunctions.has(name) &&
            call?.type === "CallExpression" &&
            call.callee === callee &&
            !isBounded(optionsOf(name, call));
          if (unbounded) {
            context.report({
              node: callee,
              message: "A synchronous child process has no `timeout`: give its options one.",
            });
          }
        }
      },
    };
  },
});
