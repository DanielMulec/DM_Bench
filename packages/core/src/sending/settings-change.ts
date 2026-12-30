import { Effect, Option } from "effect";

import type { KeepReceipt } from "../receipts.ts";
import type { SentWith } from "../session-records/changes.ts";
import type { Declarations } from "../settings/declarations.ts";
import { SessionSettings } from "../shapes.ts";
import type { HarnessDeclarations, OptionPicks, SessionId, SettingsChange } from "../shapes.ts";
import { settingsRequest } from "./client-requests.ts";
import type { ChangeOfSession } from "./client-requests.ts";
import { refuse, refuseSettings } from "./refusals.ts";
import type { SendingState } from "./state.ts";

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
 * What the Session is set to as its Turn starts, or a message is sent into its running Turn; read
 * under the permit of `taking`, no change crosses it.
 */
export const settingsForTurn = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(
    state.settings.settledNow(sessionId),
    Option.match({
      onNone: () => refuse("sessionNotFound", "The Host has no such Session."),
      onSome: Effect.succeed,
    }),
  );

/**
 * What the Turn of a Queued Message runs with: what the Session was set to when the message was
 * sent, in the Permission Mode the Session is set to now; none for a Session that is gone. Read under
 * the permit of `taking`.
 */
export const settingsForQueued = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  { picks, plan }: SentWith,
) {
  const now = yield* state.settings.of(sessionId);
  const declared = yield* state.settings.declarations(sessionId);
  return Option.map(
    now,
    ({ permissionMode }) =>
      declared.settle(new SessionSettings({ permissionMode, picks, plan })).settings,
  );
});

const checkAndSave = Effect.fnUntraced(function* (
  state: SendingState,
  change: ChangeOfSession,
  keep: KeepReceipt<void>,
) {
  const here =
    !state.deletions.has(change.sessionId) &&
    (yield* state.settings.change(
      change.sessionId,
      (current, now) => {
        const { changed, saved } = withChange(current, change, now);
        const notDeclared = whyUndeclared(change, now.declaredFor(changed.picks));
        return notDeclared === undefined
          ? Effect.succeed(saved)
          : refuseSettings("notDeclared", notDeclared);
      },
      keep(),
    ));
  if (!here) {
    return yield* refuseSettings("sessionNotFound", "The Host has no such Session.");
  }
});

/**
 * Checks the change and saves it, uninterruptibly once checked, also while a Turn runs, which goes
 * on with what it started with. It ends no stream: the next message asks the Harness Adapter
 * whether the open stream takes it.
 */
export const takeSettings = (state: SendingState, change: ChangeOfSession) =>
  state.receipts.once(settingsRequest(change), (keep) =>
    state.taking.withPermit(Effect.uninterruptible(checkAndSave(state, change, keep))),
  );
