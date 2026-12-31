import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";
import type { OxlintConfig } from "vite-plus/lint";
import { playwright } from "vite-plus/test/browser-playwright";
import react from "@vitejs/plugin-react";
import {
  buildBeforeJourneys,
  hostCommands,
  environmentAwayFromTheUsersHarnessFiles,
  testWorkers,
  windowPageForJourneys,
} from "@dm-bench/window-program/journeys";

Object.assign(process.env, environmentAwayFromTheUsersHarnessFiles());

const workers = testWorkers(process.env);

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

// Holds an agent's temporary scripts and logs.
const scratchFolder = ".scratch/**";

const testFiles = ["**/*.test.ts", "**/*.test.tsx"];
const browserTestFiles = ["**/*.browser.test.{ts,tsx}"];
const testAndSupportFiles = [...testFiles, "**/test-support/**"];

const testFilesOverTheCap = [
  // oxlint-disable-next-line dm-bench/no-harness-name -- the cap is lifted for each file on its own path, in whichever Module it is
  "modules/harness-claude-code/src/host.test.ts",
  // oxlint-disable-next-line dm-bench/no-harness-name -- the cap is lifted for each file on its own path, in whichever Module it is
  "modules/harness-claude-code/src/snapshots.test.ts",
  "packages/core/src/host.test.ts",
  "packages/core/src/owed-work.test.ts",
  "packages/core/src/receipts.test.ts",
  "programs/window/shots/shots.browser.test.ts",
];

// A new text or migration adds to its list and changes nothing before it.
const listsThatOnlyGrow = [
  "packages/core/src/texts.ts",
  "packages/core/src/database/migrations.ts",
];

export default defineConfig({
  staged: {
    "*": "effect-tsgo vp fmt --no-error-on-unmatched-pattern",
  },
  fmt: { ignorePatterns: [scratchFolder] },
  lint: {
    extends: [cloudflare, strict],
    env: cloudflare.env,
    // .pi holds the agent harness's own extensions, which are not DM Bench's code.
    ignorePatterns: [...cloudflare.ignorePatterns, ".pi/**", scratchFolder],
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
      // No code outside a Harness Adapter's package names a Harness (ADRs 0003 and 0031).
      "dm-bench/no-harness-name": "error",
      // Every comment that switches off a rule says why.
      "dm-bench/require-suppression-reason": "error",
      // Every synchronous child process has a `timeout`: such a call blocks the event loop until
      // the child exits (https://nodejs.org/api/child_process.html#synchronous-process-creation).
      "dm-bench/require-sync-child-timeout": "error",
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
        files: [...testFiles, "packages/core/src/test-support/served-requests.ts"],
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
        files: [...testAndSupportFiles, "**/vite.config.ts", "scripts/fixtures/**"],
        rules: switchedOff([
          "dm-bench/no-use-effect",
          "dm-bench/no-raw-form-controls",
          "dm-bench/token-colours-only",
        ]),
      },
      {
        files: testAndSupportFiles,
        rules: {
          "eslint/max-lines": ["error", { max: 1500, skipBlankLines: true, skipComments: true }],
        },
      },
      {
        files: [
          ...testFilesOverTheCap,
          ...listsThatOnlyGrow,
          "**/vite.config.ts",
          "scripts/fixtures/**",
        ],
        rules: switchedOff(["eslint/max-lines"]),
      },
      {
        // The files that support the tests plant nothing, so they keep the rule on comments.
        files: [...testFiles, "**/vite.config.ts", "scripts/fixtures/**"],
        rules: switchedOff(["dm-bench/restricted-comments"]),
      },
      {
        // The shared library that draws Variant A's controls in its tokens.
        files: ["packages/ui/**"],
        rules: switchedOff(["dm-bench/no-raw-form-controls", "dm-bench/token-colours-only"]),
      },
      {
        // No test waits on real time, as a trial: in the test files and their support files.
        files: testAndSupportFiles,
        rules: { "dm-bench/no-real-time-wait-in-tests": "error" },
      },
      {
        // A journey waits for every state it checks.
        files: browserTestFiles,
        rules: { "dm-bench/no-unpolled-page-read": "error" },
      },
      {
        // The same rule of Vitest's plugin misses the testers of @effect/vitest.
        files: testFiles,
        rules: { "dm-bench/no-identical-title": "error" },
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
          "packages/core/src/client/images.ts",
          "packages/core/src/images-http.ts",
          "packages/core/src/stored-images.ts",
          "packages/core/src/client/window-atoms.ts",
          "packages/core/src/frame/window.tsx",
          "packages/core/src/frame/settings-page.tsx",
          "packages/core/src/frame/slots.ts",
          "packages/core/src/host.ts",
          "packages/core/src/host-requests.ts",
          "packages/core/src/projects/statements.ts",
          "packages/core/src/receipts.ts",
          "packages/core/src/host-identity.ts",
          "packages/core/src/session-records/statements.ts",
          "packages/core/src/session-records/left-open.ts",
          "packages/core/src/session-records/queue.ts",
          "packages/core/src/session-records/changed-turns.ts",
          "packages/core/src/session-records/cut-turns.ts",
          "packages/core/src/settings.ts",
          "packages/core/src/bench-settings.ts",
          "packages/core/src/database/*.ts",
          "programs/host/src/main.ts",
          "modules/harness-*/scripts/*.ts",
          "modules/session-view/src/client/session-atoms.ts",
          "modules/session-view/src/client/attached-images.ts",
          "modules/session-view/src/client/held-record.ts",
          "modules/session-view/src/client/queue-actions.ts",
          "modules/session-view/src/client/queue-claims.ts",
          "modules/session-view/src/client/queue-edits.ts",
          "modules/session-view/src/client/sending.ts",
          "modules/session-view/src/client/unsent-message.ts",
          "modules/session-view/src/client/written-message.ts",
          "modules/session-view/src/window/failed-requests.ts",
          "modules/session-view/src/window/host-image.tsx",
          "modules/session-view/src/window/image-intake.tsx",
          "modules/session-view/src/window/session-view.tsx",
          "modules/session-view/src/window/use-queue.ts",
          "modules/session-view/src/window/diff-panel.tsx",
          "modules/session-view/src/window/session-columns.tsx",
          "modules/session-view/src/window/task-rows-open.tsx",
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
          ...workers,
          name: "node",
          // Many of these tests start real processes, which take longest on CI's computers.
          testTimeout: (process.env["CI"] ?? "") === "" ? 30_000 : 60_000,
          include: ["{packages,modules,programs,scripts}/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/*.browser.test.ts"],
        },
      },
      {
        // The components of the Modules and of the shared libraries, each drawn on its own in
        // real Chromium.
        plugins: [react()],
        test: {
          ...workers,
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
          include: [
            "effect",
            "effect/http",
            "effect/reactivity",
            "effect/rpc",
            "effect/socket",
            "effect/testing",
          ],
        },
        test: {
          ...workers,
          name: "browser",
          include: ["src/**/*.browser.test.ts"],
          globalSetup: [buildBeforeJourneys],
          // For `expect.poll`, whose own default is 1 s. An `expect.element` without a limit waits
          // for as long as its test may run (seen with Vitest 5.1.2).
          expect: { poll: { timeout: 10_000 } },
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
