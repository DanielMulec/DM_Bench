/**
 * The lint rules of DM Bench's own, as an oxlint plugin named `dm-bench`.
 */
import { definePlugin, defineRule } from "vite-plus/lint/plugins";
import type { ESTree, Ranged } from "vite-plus/lint/plugins";

import { harnessNames } from "./harness-names.ts";

// The attributes whose value is a text a person reads or hears.
const textAttributes = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "label",
  "placeholder",
  "title",
]);

/**
 * A component holds no text of its own: the value of an attribute that carries a text
 * comes from the interface's one function for texts, never from a string written in place.
 * `react/jsx-no-literals` covers the texts between the tags.
 */
const noOwnTextAttribute = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids a text written in place in an attribute that carries a text." },
  },
  create: (context) => ({
    JSXAttribute: (node) => {
      if (node.name.type !== "JSXIdentifier" || !textAttributes.has(node.name.name)) {
        return;
      }
      const value =
        node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value;
      const writtenInPlace =
        (value?.type === "Literal" && typeof value.value === "string") ||
        value?.type === "TemplateLiteral";
      if (writtenInPlace) {
        context.report({
          node,
          message: `The text of \`${node.name.name}\` comes from the interface's texts, through \`text\`.`,
        });
      }
    },
  }),
});

// The words of a name or a text: split at every sign that is no letter or digit, and where
// camel case or digits begin a new word, so that `askClaudeTwice`, `CLAUDE_RUN` and
// `harness-claude-code` each hold the word.
const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .split(
      /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u,
    )
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

const named = new Set(harnessNames);
const harnessNamedIn = (text: string): string | undefined =>
  wordsOf(text).find((word) => named.has(word));

/**
 * No code outside a Harness Adapter's package names a Harness (ADRs 0003 and 0010): not in a
 * name, a string, a text of the interface or an import path. The registering lists and the
 * list of the words are let off in the lint's configuration; comments may name a Harness.
 */
const noHarnessName = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Forbids a Harness's name in code outside its Harness Adapter's package.",
    },
  },
  create: (context) => {
    const check = (node: Ranged, text: string) => {
      const name = harnessNamedIn(text);
      if (name !== undefined) {
        context.report({
          node,
          message: `\`${name}\` names a Harness: only its Harness Adapter's package and the registering lists may.`,
        });
      }
    };
    return {
      Identifier: (node) => check(node, node.name),
      PrivateIdentifier: (node) => check(node, node.name),
      JSXIdentifier: (node) => check(node, node.name),
      Literal: (node) => {
        if (typeof node.value === "string") {
          check(node, node.value);
        }
      },
      // Both as written and as read, so that an escape hides no name.
      TemplateElement: (node) => check(node, `${node.value.raw} ${node.value.cooked ?? ""}`),
      JSXText: (node) => check(node, node.value),
    };
  },
});

// A comment of Effect's own that switches off one of its rules.
const effectSwitchOff = /^[\s*]*@effect-diagnostics(?:-next-line)?(?![\w-])/u;

/**
 * A comment that switches off a lint rule says why, after `--`, in every form of such a
 * comment. A switch-off comment of Effect's own fails whatever it says: every Effect rule
 * DM Bench runs is a lint rule, so the lint's form, which asks for the reason, always exists.
 */
const requireSuppressionReason = defineRule({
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

const realTimers = new Set(["setTimeout", "setInterval", "setImmediate"]);
const globalObjects = new Set(["globalThis", "window", "self", "global"]);
const timerModules = new Set(["timers", "node:timers", "timers/promises", "node:timers/promises"]);
// What Node's timers modules wait with: their timers, and the scheduler of the promises.
const timerModuleWaits = new Set([...realTimers, "scheduler"]);
const effectSleeps = new Set(["sleep", "delay"]);
const effectRunners = new Set([
  "runCallback",
  "runFork",
  "runPromise",
  "runPromiseExit",
  "runSync",
  "runSyncExit",
]);
const testClockMoves = new Set(["adjust", "setTime"]);

// The testers of @effect/vitest, as `it.<name>` or imported on their own.
const liveTesters = new Set(["live"]);
const testClockTesters = new Set(["effect", "layer"]);

// The name a callee starts from and the names it goes on with: `it.live.skip(x)` is `it`
// with `live` and `skip`.
const calleeNames = (callee: ESTree.Node): { root: string; members: ReadonlyArray<string> } => {
  const members: Array<string> = [];
  let current = callee;
  for (;;) {
    if (current.type === "MemberExpression") {
      members.unshift(current.property.type === "Identifier" ? current.property.name : "");
      current = current.object;
    } else if (current.type === "CallExpression") {
      current = current.callee;
    } else {
      return { root: current.type === "Identifier" ? current.name : "", members };
    }
  }
};

type ClockName = "live" | "test";

// The clock a call that is handed an Effect runs it on: Effect's test clock in `it.effect`
// and `it.layer`, the live clock in `it.live`, in `TestClock.withLive` and where `Effect`
// runs it itself; nothing when the call does not decide.
const clockOf = (call: ESTree.CallExpression): ClockName | undefined => {
  const { root, members } = calleeNames(call.callee);
  const [first = ""] = members;
  const tester = root === "it" ? first : root;
  if (liveTesters.has(tester)) {
    return "live";
  }
  if (testClockTesters.has(tester)) {
    return "test";
  }
  const live =
    (root === "TestClock" && first === "withLive") ||
    (root === "Effect" && effectRunners.has(first));
  return live ? "live" : undefined;
};

// The clock a call runs on, by the nearest call around it that decides.
const clockAround = (node: ESTree.Node): ClockName | undefined => {
  for (let current = node.parent; current !== null; current = current.parent) {
    const clock = current.type === "CallExpression" ? clockOf(current) : undefined;
    if (clock !== undefined) {
      return clock;
    }
  }
  return undefined;
};

// `name(...)` on its own or `object.name(...)`, as the two names.
const calledNames = (callee: ESTree.Node): { object: string; name: string } => {
  if (callee.type === "Identifier") {
    return { object: "", name: callee.name };
  }
  if (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.property.type === "Identifier"
  ) {
    return { object: callee.object.name, name: callee.property.name };
  }
  return { object: "", name: "" };
};

/**
 * No test waits on real time, as a trial: in a test file or its support files (where the
 * lint's configuration turns it on), a wait on a real timer and a sleep on the live clock
 * fail. A test waits for the event itself or moves Effect's test clock. Polling for a state
 * of the page, which the Window's journeys do, is no such wait.
 */
const noRealTimeWaitInTests = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Forbids a wait on a real timer and a sleep on the live clock in tests." },
  },
  create: (context) => {
    const report = (node: Ranged) =>
      context.report({
        node,
        message:
          "A test waits on real time: wait for the event itself, or move Effect's test clock with `TestClock.adjust`.",
      });
    // A sleep that no call around it puts on a clock waits on the live clock unless the file
    // moves Effect's test clock, which is only known once the whole file is read.
    const undecidedSleeps: Array<Ranged> = [];
    let movesTestClock = false;
    return {
      ImportDeclaration: (node) => {
        if (!timerModules.has(node.source.value)) {
          return;
        }
        // The whole module, or one of the names it waits with.
        for (const specifier of node.specifiers) {
          const waits =
            specifier.type !== "ImportSpecifier" ||
            (specifier.imported.type === "Identifier" &&
              timerModuleWaits.has(specifier.imported.name));
          if (waits) {
            report(specifier);
          }
        }
      },
      CallExpression: (node) => {
        const { object, name } = calledNames(node.callee);
        if (realTimers.has(name) && (object === "" || globalObjects.has(object))) {
          report(node.callee);
        } else if (object === "TestClock" && testClockMoves.has(name)) {
          movesTestClock = true;
        } else if (object === "Effect" && effectSleeps.has(name)) {
          const clock = clockAround(node);
          if (clock === "live") {
            report(node.callee);
          } else if (clock === undefined) {
            undecidedSleeps.push(node.callee);
          }
        }
      },
      "Program:exit": () => {
        if (!movesTestClock) {
          undecidedSleeps.forEach(report);
        }
      },
    };
  },
});

// `Atom.fn(...)` or `<runtime>.fn(...)`, and the curried `<runtime>.fn<Arg>()(...)`: a function
// atom, whose calls a new call interrupts unless it says `concurrent: true`.
const isAtomFn = (callee: ESTree.Node): boolean =>
  callee.type === "MemberExpression" &&
  callee.property.type === "Identifier" &&
  callee.property.name === "fn" &&
  callee.object.type === "Identifier" &&
  (callee.object.name === "Atom" || /runtime$/iu.test(callee.object.name));

const namesConcurrent = (options: ESTree.Node | undefined): boolean =>
  options?.type === "ObjectExpression" &&
  options.properties.some(
    (property) =>
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === "concurrent",
  );

/**
 * A function atom says whether its calls may overlap. By default a new call interrupts the
 * one still running, which silently cuts off a request to the Host on its way; each one
 * names `concurrent: true` to carry every call to its end, or `concurrent: false` to let the
 * newest call win.
 */
const explicitFnConcurrency = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Requires a function atom to name `concurrent` in its options." },
  },
  create: (context) => ({
    CallExpression: (node) => {
      const curried =
        node.callee.type === "CallExpression" &&
        node.callee.arguments.length === 0 &&
        isAtomFn(node.callee.callee);
      const direct = isAtomFn(node.callee) && node.arguments.length > 0;
      if ((curried || direct) && !namesConcurrent(node.arguments[1])) {
        context.report({
          node: node.callee,
          message:
            "Say whether calls may overlap: `{ concurrent: true }` carries each call to its end, `{ concurrent: false }` lets a new call interrupt the one running.",
        });
      }
    },
  }),
});

export default definePlugin({
  meta: { name: "dm-bench" },
  rules: {
    "no-own-text-attribute": noOwnTextAttribute,
    "no-harness-name": noHarnessName,
    "require-suppression-reason": requireSuppressionReason,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "explicit-fn-concurrency": explicitFnConcurrency,
  },
});
