import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const isAtomOrRuntimeFn = (callee: ESTree.Node): boolean =>
  callee.type === "MemberExpression" &&
  callee.property.type === "Identifier" &&
  callee.property.name === "fn" &&
  callee.object.type === "Identifier" &&
  (callee.object.name === "Atom" || /runtime$/iu.test(callee.object.name));

const namesConcurrent = (options: ESTree.Node | undefined): boolean =>
  options?.type === "ObjectExpression" &&
  options.properties.some(
    (property) =>
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === "concurrent",
  );

/**
 * A function atom (`Atom.fn(…)`, `<runtime>.fn(…)` and the curried `<runtime>.fn<Arg>()(…)`)
 * says whether its calls may overlap. By default a new call interrupts the one still running,
 * which silently cuts off a request to the Host on its way; each one names `concurrent: true`
 * to carry every call to its end, or `concurrent: false` to let the newest call win.
 */
export const explicitFnConcurrency = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Requires a function atom to name `concurrent` in its options." },
  },
  create: (context) => ({
    CallExpression: (node) => {
      const curried =
        node.callee.type === "CallExpression" &&
        node.callee.arguments.length === 0 &&
        isAtomOrRuntimeFn(node.callee.callee);
      const direct = isAtomOrRuntimeFn(node.callee) && node.arguments.length > 0;
      if ((curried || direct) && !namesConcurrent(node.arguments[1])) {
        context.report({
          node: node.callee,
          message:
            "Say whether calls may overlap: `{ concurrent: true }` carries each call to its end, `{ concurrent: false }` lets a new call interrupt the one running.",
        });
      }
    },
  }),
});
