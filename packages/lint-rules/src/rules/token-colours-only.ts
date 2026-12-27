import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree, Ranged } from "vite-plus/lint/plugins";

const colourUtilities = [
  "bg",
  "text",
  "border(?:-[trblxyse])?",
  "ring",
  "ring-offset",
  "outline",
  "fill",
  "stroke",
  "shadow",
  "inset-shadow",
  "drop-shadow",
  "from",
  "via",
  "to",
  "decoration",
  "divide",
  "placeholder",
  "caret",
  "accent",
].join("|");
const paletteColours = [
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
  "slate",
  "gray",
  "zinc",
  "neutral",
  "stone",
  "black",
  "white",
].join("|");
const arbitraryColour = String.raw`\[(?:#|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color|(?:${paletteColours})\])`;
const opacity = String.raw`(?:\/(?:\d+|\[[^\]\s]*\]))?`;
const paletteOrArbitraryColour = new RegExp(
  String.raw`(?:^|[\s:])(?:(?:${colourUtilities})-(?:(?:${paletteColours})(?:-\d{2,3})?${opacity}(?=$|\s)|${arbitraryColour})|\[(?:background-)?color:)`,
  "u",
);

const classNameAttributes = new Set(["className", "class"]);
const classNameFunctions = new Set(["cn", "cva", "clsx", "twMerge"]);
const classNameHolder = /class(?:es|name|names)?$/iu;

const holdsClassNames = (node: ESTree.Node): boolean => {
  switch (node.type) {
    case "JSXAttribute":
      return node.name.type === "JSXIdentifier" && classNameAttributes.has(node.name.name);
    case "CallExpression":
      return node.callee.type === "Identifier" && classNameFunctions.has(node.callee.name);
    case "VariableDeclarator":
      return node.id.type === "Identifier" && classNameHolder.test(node.id.name);
    case "Property":
      return node.key.type === "Identifier" && classNameHolder.test(node.key.name);
    default:
      return false;
  }
};

const inClassNames = (node: ESTree.Node): boolean => {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (holdsClassNames(current)) {
      return true;
    }
  }
  return false;
};

/**
 * The Window draws in Variant A's Light and Dark tokens (#10): outside `packages/ui`, a class
 * names a colour by its token (`bg-background`, `text-muted-foreground`, `border-destructive`),
 * never by a Tailwind palette colour or an arbitrary value, which would look the same in both.
 * It reads the strings of a `className`, of `cn`, `cva`, `clsx` and `twMerge`, and of a
 * variable or property whose name ends in `class`, `classes` or `className`.
 */
export const tokenColoursOnly = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids palette and arbitrary colours outside @dm-bench/ui." },
  },
  create: (context) => {
    const check = (node: Ranged & ESTree.Node, text: string) => {
      if (paletteOrArbitraryColour.test(text) && inClassNames(node)) {
        context.report({
          node,
          message:
            "Name the colour by its Variant A token (`bg-background`, `text-muted-foreground`, …), not by a palette colour or an arbitrary value.",
        });
      }
    };
    return {
      Literal: (node) => {
        if (typeof node.value === "string") {
          check(node, node.value);
        }
      },
      TemplateElement: (node) => check(node, node.value.cooked ?? node.value.raw),
    };
  },
});
