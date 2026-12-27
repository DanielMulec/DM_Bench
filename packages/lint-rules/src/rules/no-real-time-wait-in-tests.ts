import { defineRule } from "vite-plus/lint/plugins";
import type { ESTree, Ranged } from "vite-plus/lint/plugins";

const realTimers = new Set(["setTimeout", "setInterval", "setImmediate"]);
const globalObjects = new Set(["globalThis", "window", "self", "global"]);
const timerModules = new Set(["timers", "node:timers", "timers/promises", "node:timers/promises"]);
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
const effectVitestLiveTesters = new Set(["live"]);
const effectVitestTestClockTesters = new Set(["effect", "layer"]);

const rootAndMembersOfCallee = (
  callee: ESTree.Node,
): { root: string; members: ReadonlyArray<string> } => {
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

const clockChosenBy = (call: ESTree.CallExpression): ClockName | undefined => {
  const { root, members } = rootAndMembersOfCallee(call.callee);
  const [first = ""] = members;
  const tester = root === "it" ? first : root;
  if (effectVitestLiveTesters.has(tester)) {
    return "live";
  }
  if (effectVitestTestClockTesters.has(tester)) {
    return "test";
  }
  const live =
    (root === "TestClock" && first === "withLive") ||
    (root === "Effect" && effectRunners.has(first));
  return live ? "live" : undefined;
};

const clockOfNearestChoosingCall = (node: ESTree.Node): ClockName | undefined => {
  for (let current = node.parent; current !== null; current = current.parent) {
    const clock = current.type === "CallExpression" ? clockChosenBy(current) : undefined;
    if (clock !== undefined) {
      return clock;
    }
  }
  return undefined;
};

const objectAndNameCalled = (callee: ESTree.Node): { object: string; name: string } => {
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
 * of the page, which the Window's journeys do, is no such wait. A sleep that no call around it
 * puts on a clock counts as live unless the file moves Effect's test clock.
 */
export const noRealTimeWaitInTests = defineRule({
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
    const sleepsOnNoChosenClock: Array<Ranged> = [];
    let movesTestClock = false;
    return {
      ImportDeclaration: (node) => {
        if (!timerModules.has(node.source.value)) {
          return;
        }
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
        const { object, name } = objectAndNameCalled(node.callee);
        if (realTimers.has(name) && (object === "" || globalObjects.has(object))) {
          report(node.callee);
        } else if (object === "TestClock" && testClockMoves.has(name)) {
          movesTestClock = true;
        } else if (object === "Effect" && effectSleeps.has(name)) {
          const clock = clockOfNearestChoosingCall(node);
          if (clock === "live") {
            report(node.callee);
          } else if (clock === undefined) {
            sleepsOnNoChosenClock.push(node.callee);
          }
        }
      },
      "Program:exit": () => {
        if (!movesTestClock) {
          sleepsOnNoChosenClock.forEach(report);
        }
      },
    };
  },
});
