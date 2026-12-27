import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree, Ranged } from "vite-plus/lint/plugins";

const effectHooks = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);

const memberName = (member: ESTree.MemberExpression): string | undefined => {
  if (!member.computed && member.property.type === "Identifier") {
    return member.property.name;
  }
  return member.property.type === "Literal" && typeof member.property.value === "string"
    ? member.property.value
    : undefined;
};

const hooksDestructured = (pattern: ESTree.Node): ReadonlyArray<ESTree.Node> =>
  pattern.type === "ObjectPattern"
    ? pattern.properties.filter(
        (property) =>
          property.type === "Property" &&
          property.key.type === "Identifier" &&
          effectHooks.has(property.key.name),
      )
    : [];

const hookUsesThroughReact = (reference: ESTree.Node): ReadonlyArray<Ranged> => {
  const { parent } = reference;
  if (parent?.type === "MemberExpression" && parent.object === reference) {
    const name = memberName(parent);
    return name !== undefined && effectHooks.has(name) ? [parent] : [];
  }
  if (parent?.type === "VariableDeclarator" && parent.init === reference) {
    return hooksDestructured(parent.id);
  }
  return [];
};

/**
 * The Client holds its state in Effect Atoms (ADR 0012), so no component keeps state in step
 * through a React effect. Each use of `useEffect`, `useLayoutEffect` or `useInsertionEffect`
 * from `react` fails: imported by name or under another name, or reached through the
 * package's default or namespace import, by a property or by destructuring. A bridge to the
 * DOM, a timer or the Shell says what it bridges in its switch-off.
 */
export const noUseEffect = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids React effects outside a reasoned bridge." },
  },
  create: (context) => {
    const report = (node: Ranged) =>
      context.report({
        node,
        message:
          "State belongs in an Effect Atom (ADR 0012). A bridge to the DOM, a timer or the Shell takes `oxlint-disable-next-line dm-bench/no-use-effect -- <what it bridges>`.",
      });
    const referencesOf = (specifier: ESTree.Node) =>
      context.sourceCode
        .getDeclaredVariables(specifier)
        .flatMap((variable) => variable.references.map((reference) => reference.identifier));
    return {
      ImportDeclaration: (node) => {
        if (node.source.value !== "react") {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            referencesOf(specifier).flatMap(hookUsesThroughReact).forEach(report);
          } else if (
            specifier.imported.type === "Identifier" &&
            effectHooks.has(specifier.imported.name)
          ) {
            referencesOf(specifier).forEach(report);
          }
        }
      },
    };
  },
});
