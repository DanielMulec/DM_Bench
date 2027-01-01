import type { ESTree } from "vite-plus/lint/plugins";

export const staticText = (node: ESTree.Node | undefined): string | undefined => {
  if (node?.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return node?.type === "TemplateLiteral" && node.expressions.length === 0
    ? (node.quasis[0]?.value.cooked ?? undefined)
    : undefined;
};

export const memberName = ({ computed, property }: ESTree.MemberExpression): string | undefined => {
  if (computed) {
    return staticText(property);
  }
  return property.type === "Identifier" ? property.name : undefined;
};
