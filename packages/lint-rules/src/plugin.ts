/**
 * The lint rules of DM Bench's own, as an oxlint plugin named `dm-bench`.
 */
import { definePlugin, defineRule } from "vite-plus/lint/plugins";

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

export default definePlugin({
  meta: { name: "dm-bench" },
  rules: { "no-own-text-attribute": noOwnTextAttribute },
});
