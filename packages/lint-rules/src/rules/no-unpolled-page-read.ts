import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const pageReads = new Set(["query", "element", "elements", "all"]);

const isPageRead = (call: ESTree.CallExpression): boolean =>
  call.arguments.length === 0 &&
  call.callee.type === "MemberExpression" &&
  !call.callee.computed &&
  call.callee.property.type === "Identifier" &&
  pageReads.has(call.callee.property.name);

const isPlainExpect = ({ callee }: ESTree.CallExpression): boolean =>
  callee.type === "Identifier" && callee.name === "expect";

const isPollingExpect = ({ callee }: ESTree.CallExpression): boolean =>
  callee.type === "MemberExpression" &&
  callee.object.type === "Identifier" &&
  callee.object.name === "expect" &&
  callee.property.type === "Identifier" &&
  callee.property.name === "poll";

const callsAround = (node: ESTree.Node): ReadonlyArray<ESTree.CallExpression> => {
  const calls: Array<ESTree.CallExpression> = [];
  let inside = node;
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "CallExpression" && current.callee !== inside) {
      calls.push(current);
    }
    inside = current;
  }
  return calls;
};

/**
 * A plain `expect(…)` around `.query()`, `.element()`, `.elements()` or `.all()` reads the page
 * once, before the Window may have drawn the state. The matchers that wait read it until it holds.
 */
export const noUnpolledPageRead = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids a plain `expect` on a page read that does not wait." },
  },
  create: (context) => {
    const reported = new Set<ESTree.Node>();
    return {
      CallExpression: (node) => {
        if (!isPageRead(node)) {
          return;
        }
        const around = callsAround(node);
        const plain = around.find(isPlainExpect);
        if (plain === undefined || reported.has(plain) || around.some(isPollingExpect)) {
          return;
        }
        reported.add(plain);
        context.report({
          node: plain.callee,
          message:
            "This `expect` reads the page once and does not wait: use `await expect.element(locator)…` or `await expect.poll(() => …)…`.",
        });
      },
    };
  },
});
