import { defineRule } from "vite-plus/lint/plugins";
import type { Ranged } from "vite-plus/lint/plugins";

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
const arbitraryColour = String.raw`\[(?:#|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color)`;
const paletteOrArbitraryColour = new RegExp(
  String.raw`(?:^|[\s:])(?:${colourUtilities})-(?:(?:${paletteColours})(?:-\d{2,3})?(?:\/\d+)?(?=$|\s)|${arbitraryColour})`,
  "u",
);

/**
 * The Window draws in Variant A's Light and Dark tokens (#10): outside `packages/ui`, a class
 * names a colour by its token (`bg-background`, `text-muted-foreground`, `border-destructive`),
 * never by a Tailwind palette colour or an arbitrary value, which would look the same in both.
 */
export const tokenColoursOnly = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids palette and arbitrary colours outside @dm-bench/ui." },
  },
  create: (context) => {
    const check = (node: Ranged, text: string) => {
      if (paletteOrArbitraryColour.test(text)) {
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
