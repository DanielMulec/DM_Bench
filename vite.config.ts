import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";
import type { OxlintConfig } from "vite-plus/lint";
import { playwright } from "vite-plus/test/browser-playwright";
import react from "@vitejs/plugin-react";
import {
  buildBeforeJourneys,
  hostCommands,
  windowPageForJourneys,
} from "@dm-bench/window-program/journeys";

type Rules = NonNullable<OxlintConfig["rules"]>;

// Every rule is an error or off: a preset's warning becomes an error.
const asErrors = (rules: Rules | undefined): Rules =>
  Object.fromEntries<Rules[string]>(
    Object.entries(rules ?? {}).map(([name, setting]) => {
      if (setting === "warn") {
        return [name, "error"];
      }
      if (Array.isArray(setting) && setting[0] === "warn") {
        return [name, ["error", ...setting.slice(1)] as const];
      }
      return [name, setting];
    }),
  );

// The Effect rules on console, Date, fetch, random numbers and timers. They are in the
// `effect-native` preset, not in `strict`, so they are named here.
const effectNativeRules = [
  "global-console",
  "global-date",
  "global-fetch",
  "global-random",
  "global-timers",
].flatMap((rule) => [`effecttsgo/${rule}`, `effecttsgo/${rule}-in-effect`]);

const switchedOff = (rules: ReadonlyArray<string>): Rules =>
  Object.fromEntries(rules.map((rule) => [rule, "off" as const]));

// Tests and the files that support them, which no rule on the size and the comments of the
// product's code covers.
const testFiles = ["**/*.test.ts", "**/*.test.tsx", "**/test-support/**"];

// The ratchet of the Spec 3 retro (#52): the files not yet split below the line limit or
// cleaned of comments, each list emptied by the track that owns it and then removed.
const overTheLineLimit = [
  "packages/core/src/client/window.ts",
  "packages/core/src/sending.ts",
  "packages/core/src/session-records.ts",
  "packages/core/src/shapes.ts",
  "modules/harness-*/scripts/journey.ts",
  "modules/harness-*/scripts/live-check.ts",
  "modules/harness-*/src/recordings.ts",
  "modules/harness-*/src/translation.ts",
];
const commentsNotYetCleanInCore: ReadonlyArray<string> = [
  "packages/core/src/bench-settings.ts",
  "packages/core/src/client/browser-storage.ts",
  "packages/core/src/client/connection.ts",
  "packages/core/src/client/held.ts",
  "packages/core/src/client/marks.ts",
  "packages/core/src/client/notifications.ts",
  "packages/core/src/client/page-address.ts",
  "packages/core/src/client/session-record.ts",
  "packages/core/src/client/shell.ts",
  "packages/core/src/client/window-atoms.ts",
  "packages/core/src/client/window.ts",
  "packages/core/src/database/database.ts",
  "packages/core/src/database/migrations.ts",
  "packages/core/src/database/sqlite.ts",
  "packages/core/src/frame/session-row.tsx",
  "packages/core/src/frame/slots.ts",
  "packages/core/src/frame/window.tsx",
  "packages/core/src/harness-slot.ts",
  "packages/core/src/host-identity.ts",
  "packages/core/src/host.ts",
  "packages/core/src/projects.ts",
  "packages/core/src/sending.ts",
  "packages/core/src/session-records.ts",
  "packages/core/src/settings.ts",
  "packages/core/src/shapes.ts",
  "packages/core/src/texts.ts",
  "packages/core/src/titles.ts",
  "packages/core/src/turns.ts",
];
const commentsNotYetCleanInHarness: ReadonlyArray<string> = [
  "modules/harness-*/scripts/cut-journey.ts",
  "modules/harness-*/scripts/journey.ts",
  "modules/harness-*/scripts/live-check.ts",
  "modules/harness-*/scripts/record.ts",
  "modules/harness-*/src/agent-sdk.ts",
  "modules/harness-*/src/file-change.ts",
  "modules/harness-*/src/host.ts",
  "modules/harness-*/src/modes.ts",
  "modules/harness-*/src/options.ts",
  "modules/harness-*/src/orphan-guard.ts",
  "modules/harness-*/src/permission-detail.ts",
  "modules/harness-*/src/prompt.ts",
  "modules/harness-*/src/recordings.ts",
  "modules/harness-*/src/resume-position.ts",
  "modules/harness-*/src/scrubbing.ts",
  "modules/harness-*/src/translation.ts",
  "modules/harness-*/src/turn-query.ts",
];
const commentsNotYetCleanElsewhere: ReadonlyArray<string> = [
  "modules/session-view/src/client/session-atoms.ts",
  "modules/session-view/src/client/shown-session.ts",
  "modules/session-view/src/window.ts",
  "modules/session-view/src/window/answer-text.tsx",
  "modules/session-view/src/window/bubble.tsx",
  "modules/session-view/src/window/decision.tsx",
  "modules/session-view/src/window/duration.ts",
  "modules/session-view/src/window/item-data.ts",
  "modules/session-view/src/window/message-box.tsx",
  "modules/session-view/src/window/question-card.tsx",
  "modules/session-view/src/window/request-card.tsx",
  "modules/session-view/src/window/request-frame.tsx",
  "modules/session-view/src/window/session-view.tsx",
  "modules/session-view/src/window/settings-controls.tsx",
  "modules/session-view/src/window/turn-end.tsx",
  "modules/session-view/src/window/turn.tsx",
  "modules/session-view/src/window/work-rows.tsx",
  "packages/ui/src/alert-dialog.tsx",
  "packages/ui/src/badge.tsx",
  "packages/ui/src/bubble.tsx",
  "packages/ui/src/button.tsx",
  "packages/ui/src/choice.tsx",
  "packages/ui/src/class-names.ts",
  "packages/ui/src/code-block.tsx",
  "packages/ui/src/copy-text.ts",
  "packages/ui/src/diff.tsx",
  "packages/ui/src/highlight.ts",
  "packages/ui/src/input.tsx",
  "packages/ui/src/menu.tsx",
  "packages/ui/src/message-scroller.tsx",
  "packages/ui/src/message.tsx",
  "packages/ui/src/sidebar.tsx",
  "packages/ui/src/spinner.tsx",
  "packages/ui/src/switch.tsx",
  "packages/ui/src/trace.tsx",
  "programs/host/src/main.ts",
  "programs/host/src/modules.ts",
  "programs/shell/src/development-app.ts",
  "programs/shell/src/development-copy.ts",
  "programs/shell/src/host-process.ts",
  "programs/shell/src/interface.ts",
  "programs/shell/src/main.ts",
  "programs/shell/src/notifications.ts",
  "programs/shell/src/preload.ts",
  "programs/shell/src/safety.ts",
  "programs/window/src/main.ts",
  "programs/window/src/modules.ts",
  "scripts/check-imports.ts",
];

export default defineConfig({
  staged: {
    "*": "effect-tsgo vp fmt --no-error-on-unmatched-pattern",
  },
  fmt: {},
  lint: {
    extends: [cloudflare, strict],
    env: cloudflare.env,
    // .pi holds the agent harness's own extensions, which are not DM Bench's code.
    ignorePatterns: [...cloudflare.ignorePatterns, ".pi/**"],
    jsPlugins: ["oxlint-plugin-complexity", "@dm-bench/lint-rules/plugin"],
    options: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      ...asErrors(cloudflare.rules),
      ...asErrors(strict.rules),
      ...Object.fromEntries(effectNativeRules.map((rule) => [rule, "error"])),
      "react/no-danger": "error",
      "react/iframe-missing-sandbox": "error",
      "eslint/no-new-func": "error",
      "eslint/no-script-url": "error",
      "unicorn/require-post-message-target-origin": "error",
      // No component holds a text of its own: every text comes from the one function.
      "react/jsx-no-literals": ["error", { noStrings: true, ignoreProps: true }],
      "dm-bench/no-own-text-attribute": "error",
      // No code outside a Harness Adapter's package names a Harness (ADRs 0003 and 0010).
      "dm-bench/no-harness-name": "error",
      // Every comment that switches off a rule says why.
      "dm-bench/require-suppression-reason": "error",
      // A function atom says whether its calls may overlap, since a new call by default
      // interrupts a request still on its way.
      "dm-bench/explicit-fn-concurrency": "error",
      // Cognitive complexity from the plugin, whose own cyclomatic count is set out of reach:
      // it counts every `case`. Cyclomatic complexity from oxlint's rule, where the
      // "modified" variant counts a whole `switch` once.
      "complexity/complexity": ["error", { cognitive: 15, cyclomatic: 1000, minLines: 0 }],
      "eslint/complexity": ["error", { max: 20, variant: "modified" }],
      "eslint/max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
      // Variant A's controls and tokens (#10), and the Client's state in Effect Atoms (ADR 0012).
      "dm-bench/no-raw-form-controls": "error",
      "dm-bench/token-colours-only": "error",
      "dm-bench/no-use-effect": "error",
    },
    overrides: [
      ...(cloudflare.overrides ?? []).map((override) => ({
        ...override,
        rules: asErrors(override.rules),
      })),
      {
        files: ["**/*.tsx"],
        rules: switchedOff(effectNativeRules),
      },
      {
        // The places that may name a Harness: a Harness Adapter's package, the lists that
        // register the Modules of a program or of its test Hosts, and the list of the words.
        files: [
          "modules/harness-*/**",
          "programs/*/src/modules.ts",
          "programs/*/test-support/modules.ts",
          "packages/lint-rules/src/harness-names.ts",
        ],
        rules: switchedOff(["dm-bench/no-harness-name"]),
      },
      {
        files: ["**/*.test.ts", "**/*.test.tsx"],
        rules: switchedOff(["effecttsgo/unstable-api-usage"]),
      },
      {
        // Code is DM Bench's memory: the product's code holds no comment that code could say.
        files: ["{packages,modules,programs,scripts}/**/*.{ts,tsx}"],
        rules: { "dm-bench/restricted-comments": "error" },
      },
      {
        // The rules on the product's code leave out the tests, which plant what the rules fail
        // on, and the guardrails' own configuration, which keeps the reason for each rule.
        files: [...testFiles, "**/vite.config.ts", "scripts/fixtures/**"],
        rules: switchedOff([
          "eslint/max-lines",
          "dm-bench/restricted-comments",
          "dm-bench/no-use-effect",
          "dm-bench/no-raw-form-controls",
          "dm-bench/token-colours-only",
        ]),
      },
      {
        // The shared library that draws Variant A's controls in its tokens.
        files: ["packages/ui/**"],
        rules: switchedOff(["dm-bench/no-raw-form-controls", "dm-bench/token-colours-only"]),
      },
      ...(overTheLineLimit.length > 0
        ? [{ files: overTheLineLimit, rules: switchedOff(["eslint/max-lines"]) }]
        : []),
      ...[
        commentsNotYetCleanInCore,
        commentsNotYetCleanInHarness,
        commentsNotYetCleanElsewhere,
      ].flatMap((files) =>
        files.length > 0
          ? [{ files: [...files], rules: switchedOff(["dm-bench/restricted-comments"]) }]
          : [],
      ),
      {
        // No test waits on real time, as a trial: in the test files and their support files.
        files: testFiles,
        rules: { "dm-bench/no-real-time-wait-in-tests": "error" },
      },
      {
        // Effect marks its RPC, socket, HTTP, SQL, file system, Node runtime and atom modules
        // unstable, and @effect/atom-react with them. The connection (ADR 0008), the database
        // part (ADR 0029), the Host program, the scripts that drive a real Harness, the
        // Client's atoms and the views that bind them to React (ADR 0012) use them by
        // decision, in these files only; any other file that wants them is added here on
        // purpose.
        files: [
          "packages/core/src/shapes.ts",
          "packages/core/src/client/connection.ts",
          "packages/core/src/client/window-atoms.ts",
          "packages/core/src/frame/window.tsx",
          "packages/core/src/frame/slots.ts",
          "packages/core/src/host.ts",
          "packages/core/src/projects.ts",
          "packages/core/src/host-identity.ts",
          "packages/core/src/session-records.ts",
          "packages/core/src/settings.ts",
          "packages/core/src/bench-settings.ts",
          "packages/core/src/database/*.ts",
          "programs/host/src/main.ts",
          "modules/harness-*/scripts/*.ts",
          "modules/session-view/src/client/session-atoms.ts",
          "modules/session-view/src/window/session-view.tsx",
        ],
        rules: switchedOff(["effecttsgo/unstable-api-usage"]),
      },
    ],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["{packages,modules,programs,scripts}/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/*.browser.test.ts"],
        },
      },
      {
        // The components of the Modules and of the shared libraries, each drawn on its own in
        // real Chromium.
        plugins: [react()],
        test: {
          name: "components",
          include: ["{modules,packages}/*/src/**/*.browser.test.tsx"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
      {
        // The Window's journeys: the build of its interface in real Chromium, against real
        // Hosts. The tests are named as the Window's program package reaches its packages.
        root: "programs/window",
        plugins: [windowPageForJourneys()],
        // Every package a journey loads is bundled before the first test, so that no
        // bundling found halfway reloads the page under a test.
        optimizeDeps: {
          include: ["effect", "effect/http", "effect/reactivity", "effect/rpc", "effect/socket"],
        },
        test: {
          name: "browser",
          include: ["src/**/*.browser.test.ts"],
          globalSetup: [buildBeforeJourneys],
          browser: {
            enabled: true,
            headless: true,
            // One time zone on every computer, so that a time of day the Window shows is the
            // same on every run; one without summer time, and far from UTC.
            provider: playwright({ contextOptions: { timezoneId: "Asia/Tokyo" } }),
            // As wide as the Shell opens the Window, so that the sidebar and the main area
            // stand side by side as they do there.
            viewport: { width: 1100, height: 800 },
            instances: [{ browser: "chromium" }],
            commands: hostCommands,
          },
        },
      },
    ],
  },
});
