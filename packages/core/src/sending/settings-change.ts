import { Effect, Option } from "effect";

import type { KeepReceipt } from "../receipts.ts";
import type { SentWith } from "../session-records/changes.ts";
import type { Declarations } from "../settings/declarations.ts";
import { ModeNotRunnable, OptionNotDeclared, PlanNotDeclared, SessionSettings } from "../shapes.ts";
import type {
  HarnessDeclarations,
  NotSentReason,
  OptionPicks,
  SessionId,
  SettingsChange,
} from "../shapes.ts";
import { settingsRequest } from "./client-requests.ts";
import type { ChangeOfSession } from "./client-requests.ts";
import { refuse, refuseSettings } from "./refusals.ts";
import type { SendingState } from "./state.ts";

/** Why DM Bench hands a message, or a change of the settings, to no Harness. */
export interface NotSentWithDetail {
  readonly reason: NotSentReason;
  /** The same in the Host's words, with the values. */
  readonly detail: string;
}

const whyUndeclared = (
  change: SettingsChange,
  declared: HarnessDeclarations,
  whosePicks: "the Session's" | "the message's",
): NotSentWithDetail | undefined => {
  const { permissionMode } = change;
  if (permissionMode !== undefined && !declared.permissionModes.includes(permissionMode)) {
    return {
      reason: new ModeNotRunnable({ permissionMode }),
      detail: `The Harness Adapter does not declare the Permission Mode ${permissionMode}.`,
    };
  }
  if (permissionMode !== undefined && declared.unsupportedModes.includes(permissionMode)) {
    return {
      reason: new ModeNotRunnable({ permissionMode }),
      detail: `The Harness does not report that it can run the Permission Mode ${permissionMode} with ${whosePicks} picks, such as the Model.`,
    };
  }
  if (change.plan === true && !declared.plan) {
    return {
      reason: new PlanNotDeclared({}),
      detail: "The Harness Adapter does not declare Plan.",
    };
  }
  for (const [option, value] of Object.entries(change.picks ?? {})) {
    const offered = declared.options.find(({ id }) => id === option);
    const reason = new OptionNotDeclared({ option });
    if (value !== null && offered === undefined) {
      return {
        reason,
        detail: `The Harness Adapter does not declare the Harness Option ${option}.`,
      };
    }
    if (value !== null && !offered?.values.some(({ id }) => id === value)) {
      return {
        reason,
        detail: `The Harness Adapter does not declare the value ${value} of the Harness Option ${option}.`,
      };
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
 * What a Queued Message's Turn is to run with, also where the Harness cannot (`whyNotRunnable`): the
 * picks and Plan it was sent with, in the Permission Mode the Session is told to be set to now, with
 * what is declared at that moment; none for a Session that is gone. Read under the permit of `taking`.
 */
export const settingsForQueued = (
  state: SendingState,
  sessionId: SessionId,
  { picks, plan }: SentWith,
) =>
  Effect.map(
    state.settings.forQueued(sessionId),
    Option.map(({ declarations, permissionMode }) => ({
      setTo: new SessionSettings({ permissionMode, picks, plan }),
      declarations,
    })),
  );

/** Why the Harness cannot run a Queued Message's Turn as it is set, or undefined where it can. */
export const whyNotRunnable = (
  { permissionMode, picks, plan }: SessionSettings,
  now: Declarations,
): NotSentWithDetail | undefined =>
  whyUndeclared({ permissionMode, plan, picks }, now.declaredFor(picks), "the message's");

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
        const notDeclared = whyUndeclared(change, now.declaredFor(changed.picks), "the Session's");
        return notDeclared === undefined
          ? Effect.succeed(saved)
          : refuseSettings("notDeclared", notDeclared.detail);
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
