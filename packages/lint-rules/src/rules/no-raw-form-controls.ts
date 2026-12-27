import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree } from "vite-plus/lint/plugins";

const choiceTypes = new Set(["checkbox", "radio"]);

const writtenText = (value: ESTree.Node | null): string | undefined => {
  if (value?.type === "Literal" && typeof value.value === "string") {
    return value.value;
  }
  if (value?.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
};

const isRawChoice = (element: ESTree.JSXOpeningElement): boolean => {
  const typeAttribute = element.attributes.find(
    (attribute) =>
      attribute.type === "JSXAttribute" &&
      attribute.name.type === "JSXIdentifier" &&
      attribute.name.name === "type",
  );
  if (typeAttribute?.type !== "JSXAttribute" || typeAttribute.value === null) {
    return false;
  }
  const value =
    typeAttribute.value.type === "JSXExpressionContainer"
      ? typeAttribute.value.expression
      : typeAttribute.value;
  const type = writtenText(value);
  return type === undefined || choiceTypes.has(type);
};

/**
 * A control of the Window comes from `@dm-bench/ui`, in Variant A's look (#10): outside
 * `packages/ui` no raw `<select>`, checkbox or radio is drawn, nor an `<input>` whose `type`
 * is not written out and so may be one.
 */
export const noRawFormControls = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids raw selects, checkboxes and radios outside @dm-bench/ui." },
  },
  create: (context) => ({
    JSXOpeningElement: (node) => {
      if (node.name.type !== "JSXIdentifier") {
        return;
      }
      const raw = node.name.name === "select" || (node.name.name === "input" && isRawChoice(node));
      if (raw) {
        context.report({
          node,
          message:
            "Use `@dm-bench/ui`'s Variant A control (`menu`, `switch` or `choice`) in place of a raw `<select>`, checkbox or radio.",
        });
      }
    },
  }),
});
