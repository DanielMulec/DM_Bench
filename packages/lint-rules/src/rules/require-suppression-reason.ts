import { defineRule } from "vite-plus/lint/plugins";

const effectSwitchOff = /^[\s*]*@effect-diagnostics(?:-next-line)?(?![\w-])/u;

/**
 * A comment that switches off a lint rule says why, after `--`, in every form of such a
 * comment. A switch-off comment of Effect's own fails whatever it says: every Effect rule
 * DM Bench runs is a lint rule, so the lint's form, which asks for the reason, always exists.
 */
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
