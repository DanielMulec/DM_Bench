import { defineRule } from "vite-plus/lint/plugins";
import type { Ranged } from "vite-plus/lint/plugins";

import { harnessNames } from "../harness-names.ts";

const wordBoundary =
  /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

const lowerCaseWordsOf = (text: string): ReadonlyArray<string> =>
  text
    .split(wordBoundary)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

const named = new Set(harnessNames);
const harnessNamedIn = (text: string): string | undefined =>
  lowerCaseWordsOf(text).find((word) => named.has(word));

/**
 * No code outside a Harness Adapter's package names a Harness (ADRs 0003 and 0010): not in a
 * name, a string, a text of the interface or an import path, also where camel case, capitals,
 * digits or an escape join the name to other words. The registering lists and the list of the
 * words are let off in the lint's configuration; comments may name a Harness.
 */
export const noHarnessName = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Forbids a Harness's name in code outside its Harness Adapter's package.",
    },
  },
  create: (context) => {
    const check = (node: Ranged, text: string) => {
      const name = harnessNamedIn(text);
      if (name !== undefined) {
        context.report({
          node,
          message: `\`${name}\` names a Harness: only its Harness Adapter's package and the registering lists may.`,
        });
      }
    };
    return {
      Identifier: (node) => check(node, node.name),
      PrivateIdentifier: (node) => check(node, node.name),
      JSXIdentifier: (node) => check(node, node.name),
      Literal: (node) => {
        if (typeof node.value === "string") {
          check(node, node.value);
        }
      },
      TemplateElement: (node) => check(node, `${node.value.raw} ${node.value.cooked ?? ""}`),
      JSXText: (node) => check(node, node.value),
    };
  },
});
