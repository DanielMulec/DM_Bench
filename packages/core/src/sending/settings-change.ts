import { Effect, Option } from "effect";

import type { Declarations } from "../settings.ts";
import { SessionSettings } from "../shapes.ts";
import type { HarnessDeclarations, OptionPicks, SessionId, SettingsChange } from "../shapes.ts";
import { endStream, endsWithTheChange } from "./open-streams.ts";
import { refuse, refuseSettings } from "./refusals.ts";
import type { SendingState } from "./state.ts";

/** A change of what a Session is set to, named by its Session. */
export type ChangeOfSession = SettingsChange & { readonly sessionId: SessionId };

const whyUndeclared = (
  change: ChangeOfSession,
  declared: HarnessDeclarations,
): string | undefined => {
  if (
    change.permissionMode !== undefined &&
    !declared.permissionModes.includes(change.permissionMode)
  ) {
    return `The Harness Adapter does not declare the Permission Mode ${change.permissionMode}.`;
  }
  if (
    change.permissionMode !== undefined &&
    declared.unsupportedModes.includes(change.permissionMode)
  ) {
    return `The Harness does not report that it can run the Permission Mode ${change.permissionMode} with the Session's picks, such as its Model.`;
  }
  if (change.plan === true && !declared.plan) {
    return "The Harness Adapter does not declare Plan.";
  }
  for (const [option, value] of Object.entries(change.picks ?? {})) {
    const offered = declared.options.find(({ id }) => id === option);
    if (value !== null && offered === undefined) {
      return `The Harness Adapter does not declare the Harness Option ${option}.`;
    }
    if (value !== null && !offered?.values.some(({ id }) => id === value)) {
      return `The Harness Adapter does not declare the value ${value} of the Harness Option ${option}.`;
    }
  }
  return undefined;
};

const picksWith = (picks: OptionPicks, change: SettingsChange["picks"]): OptionPicks => {
  const applied: Record<string, string> = { ...picks };
  for (const [option, value] of Object.entries(change ?? {})) {
    if (value === null) {
      delete applied[option];
    } else {
      applied[option] = value;
    }
  }
  return applied;
};

const withChange = (
  current: SessionSettings,
  change: ChangeOfSession,
  now: Declarations,
): { readonly changed: SessionSettings; readonly saved: SessionSettings } => {
  const changed = new SessionSettings({
    permissionMode: change.permissionMode ?? current.permissionMode,
    plan: change.plan ?? current.plan,
    picks:
      change.picks === undefined
        ? current.picks
        : picksWith(now.settle(current).settings.picks, change.picks),
  });
  return {
    changed,
    saved: change.picks === undefined ? changed : now.settle(changed).settings,
  };
};

/**
 * What the Session is set to, read as its Turn starts, with each pick that is no longer
 * declared back on Default; no change crosses it.
 */
export const settingsForTurn = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(
    state.settings.of(sessionId),
    Option.match({
      onNone: () => refuse("sessionNotFound", "The Host has no such Session."),
      onSome: (saved) =>
        Effect.map(state.settings.declarations(sessionId), (now) => now.settle(saved).settings),
    }),
  );

const checkAndSave = Effect.fnUntraced(function* (state: SendingState, change: ChangeOfSession) {
  const current = state.deletions.has(change.sessionId)
    ? Option.none()
    : yield* state.settings.of(change.sessionId);
  if (Option.isNone(current)) {
    return yield* refuseSettings("sessionNotFound", "The Host has no such Session.");
  }
  if (yield* state.records.hasOpenTurn(change.sessionId)) {
    return yield* refuseSettings(
      "turnRunning",
      "A Turn is running in the Session; what it is set to can be changed when the Turn has ended.",
    );
  }
  const held = state.streams.get(change.sessionId);
  if (change.picks !== undefined && (held?.tasks.size ?? 0) > 0) {
    return yield* refuseSettings(
      "backgroundTasksRunning",
      "A Background Task of the Session is open; its Harness Options can be changed once every task has ended.",
    );
  }
  const now = yield* state.settings.declarations(change.sessionId);
  const { changed, saved } = withChange(current.value, change, now);
  const notDeclared = whyUndeclared(change, now.declaredFor(changed.picks));
  if (notDeclared !== undefined) {
    return yield* refuseSettings("notDeclared", notDeclared);
  }
  yield* state.settings.save(change.sessionId, saved);
  const withTasks = Option.exists(state.slot, ({ adapter }) =>
    adapter.capabilities.includes("backgroundTasks"),
  );
  if (held !== undefined && endsWithTheChange(held, now.settle(saved).settings, withTasks)) {
    yield* endStream(held);
  }
});

/**
 * Checks the change and saves it, uninterruptibly once it is checked. A change of the Harness
 * Options is refused while a Background Task of the Session is open, as its Harness runs with
 * the picks it was started with; the Permission Mode and Plan are taken, and the next Turn
 * carries them to the Harness. A change of the picks while the held stream waits after its
 * Background Tasks ended (`endsWithTheChange`) ends that stream at once, so that the next Turn
 * starts the Harness anew as the Session is set.
 */
export const takeSettings = (state: SendingState, change: ChangeOfSession) =>
  state.taking.withPermit(Effect.uninterruptible(checkAndSave(state, change)));
