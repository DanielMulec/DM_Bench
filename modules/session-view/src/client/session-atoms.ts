import { followSession, sessionKey, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, HostClient, SessionRef } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type {
  AnswerRefusal,
  Turn,
  TurnId,
  RefusedFor,
  RequestAnswer,
  SendRefusal,
  SettingsChange,
  SettingsRefusal,
} from "@dm-bench/core/shapes";
import { Effect, Option, Stream } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { makeAttachedAtoms, storedImagesOf } from "./attached-images.ts";
import type { AttachedImage } from "./attached-images.ts";
import type { PendingMessage } from "./shown-session.ts";

/** Why a Client Request came to nothing, whatever it asked, in the words it was reported in. */
export type ConnectionFailure =
  | { readonly _tag: "AccessRefused" | "RequestIdUsed"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/**
 * A refused message keeps whether the running Turn's Permission Mode was not known as the refusal
 * arrived, so what the Window says of it does not change once the Turn ends (#94).
 */
export type NotSent =
  | {
      readonly _tag: "Refused";
      readonly reason: SendRefusal;
      readonly turnModeUnknown: boolean;
      readonly refusedFor: RefusedFor | undefined;
    }
  | ConnectionFailure;

export type NotAnswered =
  | { readonly _tag: "Refused"; readonly reason: AnswerRefusal }
  | ConnectionFailure;

export type NotChanged =
  | { readonly _tag: "Refused"; readonly reason: SettingsRefusal }
  | ConnectionFailure;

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

const unsaved = (record: HeldRecord | undefined, pending: ReadonlyArray<PendingMessage>) => {
  const savedIds = new Set<string>((record?.items ?? []).map((item) => item.id));
  return pending.filter((message) => !savedIds.has(message.id));
};

/**
 * Whether a Turn runs in the Session as the session view holds it, or a sent message is still
 * on its way to start one: then the message box does not send.
 */
export const turnRunning = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): boolean => unsaved(record, pending).length > 0 || openTurnOf(record) !== undefined;

/** The Turn that runs in the Session as the session view holds it, if one does. */
export const openTurnOf = (record: HeldRecord | undefined): Turn | undefined =>
  (record?.turns ?? []).findLast((turn) => turn.end === null);

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const connectionFailureOf = (failure: {
  readonly _tag: "AccessRefused" | "RequestIdUsed" | "RpcClientError";
  readonly message: string;
}): ConnectionFailure => ({
  _tag: failure._tag === "RpcClientError" ? "NotReached" : failure._tag,
  detail: failure.message,
});

const notSentOf =
  (openTurn: () => Turn | undefined) =>
  (
    failure:
      | {
          readonly _tag: "SendRefused";
          readonly reason: SendRefusal;
          readonly refusedFor?: RefusedFor;
        }
      | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
  ): NotSent =>
    failure._tag === "SendRefused"
      ? {
          _tag: "Refused",
          reason: failure.reason,
          turnModeUnknown: openTurn()?.permissionMode === null,
          refusedFor: failure.refusedFor,
        }
      : connectionFailureOf(failure);

const notAnsweredOf = (
  failure:
    | { readonly _tag: "AnswerRefused"; readonly reason: AnswerRefusal }
    | {
        readonly _tag: "AccessRefused" | "RequestIdUsed" | "RpcClientError";
        readonly message: string;
      },
): NotAnswered =>
  failure._tag === "AnswerRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const notChangedOf = (
  failure:
    | { readonly _tag: "SettingsRefused"; readonly reason: SettingsRefusal }
    | {
        readonly _tag: "AccessRefused" | "RequestIdUsed" | "RpcClientError";
        readonly message: string;
      },
): NotChanged =>
  failure._tag === "SettingsRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const makeFor = (runtime: Atom.AtomRuntime<WindowClient>, ref: SessionRef) => {
  const record = runtime.atom(
    Stream.unwrap(
      Effect.map(connection, ({ client }) =>
        followSession(client.OpenSession({ sessionId: ref.sessionId })),
      ),
    ),
  );
  const pending = Atom.keepAlive(Atom.make<ReadonlyArray<PendingMessage>>([]));
  const draft = Atom.keepAlive(Atom.make(""));
  const attachedAtoms = makeAttachedAtoms(runtime);
  const forgetAndPutBack = (
    registry: AtomRegistry.AtomRegistry,
    id: SessionItemId,
    text: string,
    sent: ReadonlyArray<AttachedImage>,
  ) =>
    Effect.suspend(() => {
      registry.set(
        pending,
        registry.get(pending).filter((message) => message.id !== id),
      );
      const boxEmpty =
        registry.get(draft) === "" &&
        registry.get(attachedAtoms.attached).length === 0 &&
        registry.get(attachedAtoms.checking) === 0;
      if (!boxEmpty) {
        return attachedAtoms.release(sent);
      }
      registry.set(draft, text);
      attachedAtoms.putBack(registry, sent);
      return Effect.void;
    });
  const send = Atom.keepAlive(
    runtime.fn(
      (_: void, get) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          const text = get(draft);
          const sent = get(attachedAtoms.attached);
          const images = storedImagesOf(sent);
          const nothing = text.trim() === "" && sent.length === 0;
          if (nothing || Option.isNone(images) || get(attachedAtoms.checking) > 0) {
            return;
          }
          const id = SessionItemId.make(globalThis.crypto.randomUUID());
          get.set(draft, "");
          get.set(attachedAtoms.attached, []);
          get.set(attachedAtoms.refused, []);
          get.set(pending, [...get(pending), { id, text, images: images.value }]);
          const { client } = yield* connection;
          yield* client
            .SendMessage({
              sessionId: ref.sessionId,
              itemId: id,
              text,
              images: images.value.map((image) => image.id),
            })
            .pipe(
              Effect.mapError(
                notSentOf(() =>
                  openTurnOf(AsyncResult.getOrElse(registry.get(record), () => undefined)),
                ),
              ),
              Effect.onError(() => forgetAndPutBack(registry, id, text, sent)),
            );
          yield* attachedAtoms.release(sent);
        }),
      { concurrent: true },
    ),
  );
  const stop = Atom.keepAlive(
    runtime.fn(
      () =>
        Effect.flatMap(connection, ({ client }) =>
          client.StopTurn({ sessionId: ref.sessionId }).pipe(Effect.mapError(connectionFailureOf)),
        ),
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
            .pipe(Effect.mapError(connectionFailureOf)),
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
            .pipe(Effect.mapError(connectionFailureOf)),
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
    draft,
    attached: attachedAtoms.attached,
    refusedFiles: attachedAtoms.refused,
    checkingFiles: attachedAtoms.checking,
    attach: attachedAtoms.attach,
    removeAttached: attachedAtoms.remove,
    image: attachedAtoms.image,
    send,
    stop,
    stoppingTasks,
    stopTask,
    stopAllTasks,
    answer,
    settings,
    changeSettings,
    changedTurns,
    panel,
    todoListOpen,
    backgroundTasksOpen,
    openTaskRows,
    changeLines,
  };
};

/**
 * The atoms of one open Session. `pending` holds each message `send` sent from this page, also once
 * the Host saved it; `send` takes off it one that failed, and puts it back into an empty box.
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
