import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

import { memberName } from "../static-text.ts";

const pageReads = new Set(["query", "element", "elements", "all"]);

/** A call around a page read, and the argument of it that the read stands in. */
interface Around {
  readonly call: ESTree.CallExpression;
  readonly argument: ESTree.Node;
}

const isPageRead = ({ arguments: handed, callee }: ESTree.CallExpression): boolean => {
  const name = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  return handed.length === 0 && name !== undefined && pageReads.has(name);
};

const isPlainExpect = ({ call: { callee } }: Around): boolean =>
  callee.type === "Identifier" && callee.name === "expect";

const isCalledAgainByPoll = ({ argument, call }: Around): boolean =>
  call.callee.type === "MemberExpression" &&
  call.callee.object.type === "Identifier" &&
  call.callee.object.name === "expect" &&
  memberName(call.callee) === "poll" &&
  call.arguments[0] === argument;

const callsAround = (node: ESTree.Node): ReadonlyArray<Around> => {
  const calls: Array<Around> = [];
  let inside = node;
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "CallExpression" && current.callee !== inside) {
      calls.push({ call: current, argument: inside });
    }
    inside = current;
  }
  return calls;
};

/**
 * A plain `expect(…)` around `.query()`, `.element()`, `.elements()` or `.all()` reads the page
 * once, before the Window may have drawn the state.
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
        const plain = around.find(isPlainExpect)?.call;
        if (plain === undefined || reported.has(plain) || around.some(isCalledAgainByPoll)) {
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
