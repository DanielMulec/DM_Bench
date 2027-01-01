import { defineRule } from "vite-plus/lint/plugins";

const attributesReadOrHeard = new Set([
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

export const noOwnTextAttribute = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids a text written in place in an attribute that carries a text." },
  },
  create: (context) => ({
    JSXAttribute: (node) => {
      if (node.name.type !== "JSXIdentifier" || !attributesReadOrHeard.has(node.name.name)) {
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
