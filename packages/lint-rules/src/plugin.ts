import { definePlugin } from "vite-plus/lint/plugins";

import { explicitFnConcurrency } from "./rules/explicit-fn-concurrency.ts";
import { noHarnessName } from "./rules/no-harness-name.ts";
import { noIdenticalTitle } from "./rules/no-identical-title.ts";
import { noOwnTextAttribute } from "./rules/no-own-text-attribute.ts";
import { noRawFormControls } from "./rules/no-raw-form-controls.ts";
import { noRealTimeWaitInTests } from "./rules/no-real-time-wait-in-tests.ts";
import { noUnpolledPageRead } from "./rules/no-unpolled-page-read.ts";
import { noUseEffect } from "./rules/no-use-effect.ts";
import { requireSuppressionReason } from "./rules/require-suppression-reason.ts";
import { requireSyncChildTimeout } from "./rules/require-sync-child-timeout.ts";
import { restrictedComments } from "./rules/restricted-comments.ts";
import { tokenColoursOnly } from "./rules/token-colours-only.ts";

export default definePlugin({
  meta: { name: "dm-bench" },
  rules: {
    "no-own-text-attribute": noOwnTextAttribute,
    "no-harness-name": noHarnessName,
    "require-suppression-reason": requireSuppressionReason,
    "require-sync-child-timeout": requireSyncChildTimeout,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "no-unpolled-page-read": noUnpolledPageRead,
    "no-identical-title": noIdenticalTitle,
    "explicit-fn-concurrency": explicitFnConcurrency,
    "restricted-comments": restrictedComments,
    "no-raw-form-controls": noRawFormControls,
    "no-use-effect": noUseEffect,
    "token-colours-only": tokenColoursOnly,
  },
});
