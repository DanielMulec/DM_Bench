/**
 * The lint rules of DM Bench's own, as an oxlint plugin named `dm-bench`.
 */
import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type { Ranged } from "vite-plus/lint/plugins";

import { harnessNames } from "./harness-names.ts";

// The attributes whose value is a text a person reads or hears.
const textAttributes = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "label",
  "placeholder",
  "title",
]);

/**
 * A component holds no text of its own: the value of an attribute that carries a text
 * comes from the interface's one function for texts, never from a string written in place.
 * `react/jsx-no-literals` covers the texts between the tags.
 */
const noOwnTextAttribute = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids a text written in place in an attribute that carries a text." },
  },
  create: (context) => ({
    JSXAttribute: (node) => {
      if (node.name.type !== "JSXIdentifier" || !textAttributes.has(node.name.name)) {
        return;
      }
      const value =
        node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value;
      const writtenInPlace =
        (value?.type === "Literal" && typeof value.value === "string") ||
        value?.type === "TemplateLiteral";
      if (writtenInPlace) {
        context.report({
          node,
          message: `The text of \`${node.name.name}\` comes from the interface's texts, through \`text\`.`,
        });
      }
    },
  }),
});

// The words of a name or a text: split at every sign that is no letter or digit, and where
// camel case or digits begin a new word, so that `askClaudeTwice`, `CLAUDE_RUN` and
// `harness-claude-code` each hold the word.
const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .split(
      /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u,
    )
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

const named = new Set(harnessNames);
const harnessNamedIn = (text: string): string | undefined =>
  wordsOf(text).find((word) => named.has(word));

/**
 * No code outside a Harness Adapter's package names a Harness (ADRs 0003 and 0010): not in a
 * name, a string, a text of the interface or an import path. The registering lists and the
 * list of the words are let off in the lint's configuration; comments may name a Harness.
 */
const noHarnessName = defineRule({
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
      // Both as written and as read, so that an escape hides no name.
      TemplateElement: (node) => check(node, `${node.value.raw} ${node.value.cooked ?? ""}`),
      JSXText: (node) => check(node, node.value),
    };
  },
});

export default definePlugin({
  meta: { name: "dm-bench" },
  rules: { "no-own-text-attribute": noOwnTextAttribute, "no-harness-name": noHarnessName },
});
