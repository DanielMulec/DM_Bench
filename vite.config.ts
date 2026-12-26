import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";
import type { OxlintConfig } from "vite-plus/lint";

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
    jsPlugins: ["oxlint-plugin-complexity"],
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
      // Cognitive complexity from the plugin, whose own cyclomatic count is set out of reach:
      // it counts every `case`. Cyclomatic complexity from oxlint's rule, where the
      // "modified" variant counts a whole `switch` once.
      "complexity/complexity": ["error", { cognitive: 15, cyclomatic: 1000, minLines: 0 }],
      "eslint/complexity": ["error", { max: 20, variant: "modified" }],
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
        files: ["**/*.test.ts", "**/*.test.tsx"],
        rules: switchedOff(["effecttsgo/unstable-api-usage"]),
      },
      {
        // Effect marks its RPC, socket, HTTP, SQL, file system and Node runtime modules
        // unstable. The connection (ADR 0008), the database part (ADR 0029) and the Host
        // program use them by decision, in these files only; any other file that wants them
        // is added here on purpose.
        files: [
          "packages/core/src/shapes.ts",
          "packages/core/src/client.ts",
          "packages/core/src/host.ts",
          "packages/core/src/projects.ts",
          "packages/core/src/database/*.ts",
          "programs/host/src/main.ts",
        ],
        rules: switchedOff(["effecttsgo/unstable-api-usage"]),
      },
    ],
  },
  test: {
    include: ["{packages,modules,programs,scripts}/**/*.test.ts"],
  },
});
