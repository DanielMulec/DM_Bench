import { defineRule } from "vite-plus/lint/plugins";

const effectSwitchOff = /^[\s*]*@effect-diagnostics(?:-next-line)?(?![\w-])/u;

export const requireSuppressionReason = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Requires a reason after `--` on every comment that switches off a rule.",
    },
  },
  create: (context) => ({
    Program: () => {
      for (const comment of context.sourceCode.getAllComments()) {
        if (effectSwitchOff.test(comment.value)) {
          context.report({
            loc: comment.loc,
            message:
              "Switch the Effect rule off as a lint rule: `oxlint-disable-next-line effecttsgo/<rule> -- <reason>`.",
          });
        }
      }
      for (const directive of context.sourceCode.getDisableDirectives().directives) {
        if (directive.type !== "enable" && directive.justification.trim() === "") {
          context.report({
            loc: directive.node.loc,
            message: "Say why the rule is switched off: end the comment with `-- <reason>`.",
          });
        }
      }
    },
  }),
});
