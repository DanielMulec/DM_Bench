import { defineRule } from "vite-plus/lint/plugins";
import type { Ranged } from "vite-plus/lint/plugins";

const effectHooks = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);

/**
 * The Client holds its state in Effect Atoms (ADR 0012), so no component keeps state in step
 * through a React effect. Each use of `useEffect`, `useLayoutEffect` or `useInsertionEffect`
 * from `react`, imported by name, under another name or through the package's object, fails;
 * a bridge to the DOM, a timer or the Shell says what it bridges in its switch-off.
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
    const reactObjects = new Set<string>();
    return {
      ImportDeclaration: (node) => {
        if (node.source.value !== "react") {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            reactObjects.add(specifier.local.name);
          } else if (
            specifier.imported.type === "Identifier" &&
            effectHooks.has(specifier.imported.name)
          ) {
            const [hook] = context.sourceCode.getDeclaredVariables(specifier);
            hook?.references.forEach((reference) => report(reference.identifier));
          }
        }
      },
      MemberExpression: (node) => {
        const throughReact =
          node.object.type === "Identifier" &&
          reactObjects.has(node.object.name) &&
          node.property.type === "Identifier" &&
          effectHooks.has(node.property.name);
        if (throughReact) {
          report(node);
        }
      },
    };
  },
});
