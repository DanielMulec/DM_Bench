import { followSession, messageBoxDraft, sessionKey, WindowClient } from "@dm-bench/core/client";
import type { HostClient, SessionRef } from "@dm-bench/core/client";
import type {
  AnswerRefusal,
  RequestAnswer,
  SessionItemId,
  TurnId,
  SettingsChange,
  SettingsRefusal,
} from "@dm-bench/core/shapes";
import { Effect, Option, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { makeAttachedAtoms, storedImagesOf } from "./attached-images.ts";
import { notCarriedOutOf } from "./not-carried-out.ts";
import type { NotCarriedOut, SharedRequestFailure } from "./not-carried-out.ts";
import { makeSendingAtoms } from "./sending.ts";
import { openTurnOf } from "./shown-session.ts";
import { makeUnsentAtoms } from "./unsent-message.ts";

export type NotAnswered =
  | { readonly _tag: "Refused"; readonly reason: AnswerRefusal }
  | NotCarriedOut;

export type NotChanged =
  | { readonly _tag: "Refused"; readonly reason: SettingsRefusal }
  | NotCarriedOut;

/** Where the diff panel is opened: at a Turn, with that file first, or null for every file. */
export interface PanelOpening {
  readonly turnId: TurnId;
  readonly file: string | null;
}

/**
 * Where the diff panel stands: where it was opened last, and how many times it was opened, so
 * that each opening draws its parts anew.
 */
export interface PanelAt extends PanelOpening {
  readonly openings: number;
}

interface StopAsked {
  readonly turnId: TurnId;
  /** Tells two presses for one Turn apart: the older one that fails leaves the newer one standing. */
  readonly attempt: number;
}

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const notAnsweredOf = (
  failure:
    | { readonly _tag: "AnswerRefused"; readonly reason: AnswerRefusal }
    | SharedRequestFailure,
): NotAnswered =>
  failure._tag === "AnswerRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : notCarriedOutOf(failure);

const notChangedOf = (
  failure:
    | { readonly _tag: "SettingsRefused"; readonly reason: SettingsRefusal }
    | SharedRequestFailure,
): NotChanged =>
  failure._tag === "SettingsRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : notCarriedOutOf(failure);

const makeFor = (runtime: Atom.AtomRuntime<WindowClient>, ref: SessionRef) => {
  const record = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) =>
        followSession(client.OpenSession({ sessionId: ref.sessionId })),
      ),
    ),
  );
  const unsentRef = { ...ref, draft: messageBoxDraft };
  const { attached, draft, kept, persistDraft } = makeUnsentAtoms(runtime, unsentRef);
  const attachedAtoms = makeAttachedAtoms(runtime, attached, kept);
  const imagesToSend = Atom.make((get) =>
    AsyncResult.isInitial(get(kept)) || get(attachedAtoms.checking) > 0
      ? Option.none()
      : storedImagesOf(get(attached)),
  );
  const { notSent, pending, send } = makeSendingAtoms(runtime, unsentRef, record, {
    attached,
    attachedAtoms,
    draft,
    imagesToSend,
  });
  const stopAsked = Atom.keepAlive(Atom.make<StopAsked | null>(null));
  let stopAttempts = 0;
  const stop = Atom.keepAlive(
    runtime.fn(
      (_: void, { registry }) => {
        const held = AsyncResult.getOrElse(registry.get(record), () => undefined);
        const turnId = openTurnOf(held)?.id;
        stopAttempts += 1;
        const attempt = stopAttempts;
        registry.set(stopAsked, turnId === undefined ? null : { turnId, attempt });
        return Effect.flatMap(connection, ({ client }) =>
          client.StopTurn({ sessionId: ref.sessionId }).pipe(Effect.mapError(notCarriedOutOf)),
        ).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (registry.get(stopAsked)?.attempt === attempt) {
                registry.set(stopAsked, null);
              }
            }),
          ),
        );
      },
      { concurrent: true },
    ),
  );
  const stoppingTasks = Atom.keepAlive(
    Atom.make<ReadonlySet<SessionItemId>>(new Set<SessionItemId>()),
  );
  const whileStopping = <E>(
    tasks: ReadonlyArray<SessionItemId>,
    get: Atom.FnContext,
    stopping: (client: HostClient) => Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      const before = get(stoppingTasks);
      const claimed = tasks.filter((id) => !before.has(id));
      get.set(stoppingTasks, new Set([...before, ...claimed]));
      yield* Effect.flatMap(connection, ({ client }) => stopping(client)).pipe(
        Effect.onError(() =>
          Effect.sync(() =>
            get.set(
              stoppingTasks,
              new Set([...get(stoppingTasks)].filter((id) => !claimed.includes(id))),
            ),
          ),
        ),
      );
    });
  const stopTask = Atom.keepAlive(
    runtime.fn(
      (task: SessionItemId, get) =>
        whileStopping([task], get, (client) =>
          client
            .StopBackgroundTask({ sessionId: ref.sessionId, itemId: task })
            .pipe(Effect.mapError(notCarriedOutOf)),
        ),
      { concurrent: true },
    ),
  );
  const stopAllTasks = Atom.keepAlive(
    runtime.fn(
      (open: ReadonlyArray<SessionItemId>, get) =>
        whileStopping(open, get, (client) =>
          client
            .StopAllBackgroundTasks({ sessionId: ref.sessionId })
            .pipe(Effect.mapError(notCarriedOutOf)),
        ),
      { concurrent: true },
    ),
  );
  const answer = Atom.keepAlive(
    runtime.fn(
      (given: { readonly itemId: SessionItemId; readonly answer: RequestAnswer }) =>
        Effect.flatMap(connection, ({ client }) =>
          client
            .AnswerRequest({ sessionId: ref.sessionId, ...given })
            .pipe(Effect.mapError(notAnsweredOf)),
        ),
      { concurrent: true },
    ),
  );
  const settings = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) =>
        client.OpenSessionSettings({ sessionId: ref.sessionId }),
      ),
    ),
  );
  const changeSettings = Atom.keepAlive(
    runtime.fn(
      (change: SettingsChange) =>
        Effect.flatMap(connection, ({ client }) =>
          client
            .ChangeSessionSettings({ sessionId: ref.sessionId, ...change })
            .pipe(Effect.mapError(notChangedOf)),
        ),
      { concurrent: true },
    ),
  );
  const changedTurns = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) => client.OpenChangedTurns({ sessionId: ref.sessionId })),
    ),
  );
  const panel = Atom.keepAlive(Atom.make<PanelAt | null>(null));
  const todoListOpen = Atom.keepAlive(Atom.make(false));
  const queueOpen = Atom.keepAlive(Atom.make(true));
  const backgroundTasksOpen = Atom.keepAlive(Atom.make(false));
  const openTaskRows = Atom.keepAlive(
    Atom.make<ReadonlySet<SessionItemId>>(new Set<SessionItemId>()),
  );
  const changeLines = Atom.family((turnId: TurnId) =>
    runtime.atom(
      Effect.flatMap(connection, ({ client }) =>
        client.ChangesOfTurn({ sessionId: ref.sessionId, turnId }),
      ),
    ),
  );
  return {
    record,
    pending,
    notSent,
    draft,
    attached,
    persistDraft,
    refusedFiles: attachedAtoms.refused,
    imagesToSend,
    attach: attachedAtoms.attach,
    removeAttached: attachedAtoms.remove,
    image: attachedAtoms.image,
    send,
    stop,
    stopAsked,
    stoppingTasks,
    stopTask,
    stopAllTasks,
    answer,
    settings,
    changeSettings,
    changedTurns,
    panel,
    todoListOpen,
    queueOpen,
    backgroundTasksOpen,
    openTaskRows,
    changeLines,
  };
};

/**
 * The atoms of one open Session, those of `makeSendingAtoms` among them. What is in the box is kept
 * while `persistDraft` is mounted.
 */
export type SessionAtoms = ReturnType<typeof makeFor>;

/** The atoms of each Session, made once for the Window's runtime and kept for the page's life. */
export const makeSessionAtoms = (runtime: Atom.AtomRuntime<WindowClient>) => {
  const made = new Map<string, SessionAtoms>();
  return (ref: SessionRef): SessionAtoms => {
    const key = sessionKey(ref);
    const existing = made.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const atoms = makeFor(runtime, ref);
    made.set(key, atoms);
    return atoms;
  };
};
