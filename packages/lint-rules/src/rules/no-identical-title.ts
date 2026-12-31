import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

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

type Callee = { readonly root: string; readonly members: ReadonlyArray<string> };

const calleeOf = (call: ESTree.CallExpression): Callee => {
  const members: Array<string> = [];
  let current: ESTree.Node = call.callee;
  for (;;) {
    if (current.type === "MemberExpression") {
      members.unshift(current.property.type === "Identifier" ? current.property.name : "");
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
  return testRoots.has(root) && members.every((member) => testVariants.has(member));
};

const staticText = (node: ESTree.Node | undefined): string | undefined => {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return node?.type === "TemplateLiteral" && node.expressions.length === 0
    ? (node.quasis[0]?.value.cooked ?? undefined)
    : undefined;
};

const groupAround = (node: ESTree.Node): ESTree.Node | undefined => {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (current.type === "CallExpression" && groupRoots.has(calleeOf(current).root)) {
      return current;
    }
  }
  return undefined;
};

/**
 * No two tests of one `describe`, or of a file outside every `describe`, have the same title.
 * `vitest/no-identical-title` does not know the testers of `@effect/vitest`, such as `it.effect`.
 */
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
