import { Effect, Option } from "effect";

import type { Declarations } from "../settings.ts";
import { SessionSettings } from "../shapes.ts";
import type { HarnessDeclarations, OptionPicks, SessionId, SettingsChange } from "../shapes.ts";
import { refuse, refuseSettings } from "./refusals.ts";
import type { SendingState } from "./state.ts";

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
 * What the Session is set to, with each pick that is no longer declared back on Default, if the
 * Host has the Session; read under the permit of `taking`, no change crosses it.
 */
export const settledSettings = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(
    state.settings.of(sessionId),
    Option.match({
      onNone: () => Effect.succeedNone,
      onSome: (saved) =>
        Effect.map(state.settings.declarations(sessionId), (now) =>
          Option.some(now.settle(saved).settings),
        ),
    }),
  );

/** What the Session is set to as its Turn starts, or a message is sent into its running Turn. */
export const settingsForTurn = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(
    settledSettings(state, sessionId),
    Option.match({
      onNone: () => refuse("sessionNotFound", "The Host has no such Session."),
      onSome: Effect.succeed,
    }),
  );

const checkAndSave = Effect.fnUntraced(function* (state: SendingState, change: ChangeOfSession) {
  const current = state.deletions.has(change.sessionId)
    ? Option.none()
    : yield* state.settings.of(change.sessionId);
  if (Option.isNone(current)) {
    return yield* refuseSettings("sessionNotFound", "The Host has no such Session.");
  }
  const now = yield* state.settings.declarations(change.sessionId);
  const { changed, saved } = withChange(current.value, change, now);
  const notDeclared = whyUndeclared(change, now.declaredFor(changed.picks));
  if (notDeclared !== undefined) {
    return yield* refuseSettings("notDeclared", notDeclared);
  }
  yield* state.settings.save(change.sessionId, saved);
});

/**
 * Checks the change and saves it, uninterruptibly once checked, also while a Turn runs, which goes
 * on with what it started with. It ends no stream: the next message asks the Harness Adapter
 * whether the open stream takes it.
 */
export const takeSettings = (state: SendingState, change: ChangeOfSession) =>
  state.taking.withPermit(Effect.uninterruptible(checkAndSave(state, change)));
