import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

import { memberName, staticText } from "../static-text.ts";

const testRoots = new Set(["it", "test"]);
const groupRoots = new Set(["describe", "suite"]);

const testVariants = new Set([
  "concurrent",
  "each",
  "effect",
  "fails",
  "live",
  "only",
  "runIf",
  "scoped",
  "scopedLive",
  "sequential",
  "skip",
  "skipIf",
  "todo",
]);

type Callee = { readonly root: string; readonly members: ReadonlyArray<string | undefined> };

const calleeOf = (call: ESTree.CallExpression): Callee => {
  const members: Array<string | undefined> = [];
  let current: ESTree.Node = call.callee;
  for (;;) {
    if (current.type === "MemberExpression") {
      members.unshift(memberName(current));
      current = current.object;
    } else if (current.type === "CallExpression") {
      current = current.callee;
    } else if (current.type === "TaggedTemplateExpression") {
      current = current.tag;
    } else {
      return { root: current.type === "Identifier" ? current.name : "", members };
    }
  }
};

const isTest = (call: ESTree.CallExpression): boolean => {
  const { root, members } = calleeOf(call);
  return (
    testRoots.has(root) &&
    members.every((member) => member !== undefined && testVariants.has(member))
  );
};

const groupAround = (node: ESTree.Node): ESTree.Node | undefined => {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "CallExpression" && groupRoots.has(calleeOf(current).root)) {
      return current;
    }
  }
  return undefined;
};

/** A group is one `describe`, without those inside it, or a file's tests outside every `describe`. */
export const noIdenticalTitle = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids two tests of one group under the same title." },
  },
  create: (context) => {
    const titlesOf = new Map<ESTree.Node | undefined, Set<string>>();
    return {
      CallExpression: (node) => {
        const [first] = node.arguments;
        const title = staticText(first);
        if (first === undefined || title === undefined || !isTest(node)) {
          return;
        }
        const group = groupAround(node);
        const titles = titlesOf.get(group) ?? new Set();
        titlesOf.set(group, titles);
        if (titles.has(title)) {
          context.report({
            node: first,
            message:
              "Another test of this group has the same title: name what sets this one apart, or delete the copy.",
          });
        }
        titles.add(title);
      },
    };
  },
});
