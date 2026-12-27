import { definePlugin } from "vite-plus/lint/plugins";

import { explicitFnConcurrency } from "./rules/explicit-fn-concurrency.ts";
import { noHarnessName } from "./rules/no-harness-name.ts";
import { noOwnTextAttribute } from "./rules/no-own-text-attribute.ts";
import { noRawFormControls } from "./rules/no-raw-form-controls.ts";
import { noRealTimeWaitInTests } from "./rules/no-real-time-wait-in-tests.ts";
import { noUseEffect } from "./rules/no-use-effect.ts";
import { requireSuppressionReason } from "./rules/require-suppression-reason.ts";
import { restrictedComments } from "./rules/restricted-comments.ts";
import { tokenColoursOnly } from "./rules/token-colours-only.ts";

/** The lint rules of DM Bench's own, as an oxlint plugin named `dm-bench`; `vite.config.ts` turns each on where it applies. */
export default definePlugin({
  meta: { name: "dm-bench" },
  rules: {
    "no-own-text-attribute": noOwnTextAttribute,
    "no-harness-name": noHarnessName,
    "require-suppression-reason": requireSuppressionReason,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "explicit-fn-concurrency": explicitFnConcurrency,
    "restricted-comments": restrictedComments,
    "no-raw-form-controls": noRawFormControls,
    "no-use-effect": noUseEffect,
    "token-colours-only": tokenColoursOnly,
  },
});
