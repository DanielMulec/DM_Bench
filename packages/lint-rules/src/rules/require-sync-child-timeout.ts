import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const optionsAt = new Map([
  ["execFileSync", 2],
  ["spawnSync", 2],
  ["execSync", 1],
]);

const nameCalled = (callee: ESTree.Node): string => {
  if (callee.type === "Identifier") {
    return callee.name;
  }
  return callee.type === "MemberExpression" && callee.property.type === "Identifier"
    ? callee.property.name
    : "";
};

const isTimeout = (property: ESTree.Node): boolean =>
  property.type === "SpreadElement" ||
  (property.type === "Property" &&
    ((!property.computed &&
      property.key.type === "Identifier" &&
      property.key.name === "timeout") ||
      (property.key.type === "Literal" && property.key.value === "timeout")));

const optionsOf = (
  call: ESTree.CallExpression,
  position: number,
): ESTree.CallExpression["arguments"][number] | undefined => {
  const [, second] = call.arguments;
  return position === 2 && second?.type === "ObjectExpression" ? second : call.arguments[position];
};

/**
 * A synchronous child process is given a `timeout`: nothing interrupts a synchronous wait, so a
 * child that never ends holds the process for good. Options the rule cannot see into pass.
 */
export const requireSyncChildTimeout = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Requires a `timeout` on every synchronous child process." },
  },
  create: (context) => ({
    CallExpression: (node) => {
      const position = optionsAt.get(nameCalled(node.callee));
      if (position === undefined) {
        return;
      }
      const options = optionsOf(node, position);
      const bounded =
        options !== undefined &&
        (options.type !== "ObjectExpression" || options.properties.some(isTimeout));
      if (!bounded) {
        context.report({
          node: node.callee,
          message:
            "A synchronous child process has no limit: give its options a `timeout`, so a child that never ends cannot hold this process.",
        });
      }
    },
  }),
});
