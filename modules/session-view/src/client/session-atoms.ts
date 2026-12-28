import { followSession, sessionKey, WindowClient } from "@dm-bench/core/client";
import type { HeldRecord, HostClient, SessionRef } from "@dm-bench/core/client";
import { SessionItemId } from "@dm-bench/core/shapes";
import type {
  AnswerRefusal,
  TurnId,
  RequestAnswer,
  SendRefusal,
  SettingsChange,
  SettingsRefusal,
} from "@dm-bench/core/shapes";
import { Effect, Option, Stream } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import { makeAttachedAtoms, storedImagesOf } from "./attached-images.ts";
import type { AttachedImage } from "./attached-images.ts";
import type { PendingMessage } from "./shown-session.ts";

/**
 * Why a Client Request did not reach the Host: the Host refused the access, or it could not
 * be reached; in the words they were reported in.
 */
export type ConnectionFailure =
  | { readonly _tag: "AccessRefused"; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/** Why a message was not sent: the Host refused it for a reason of its own, or it did not reach the Host. */
export type NotSent =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | ConnectionFailure;

/** Why an answer was not given: the Host refused it for a reason of its own, or it did not reach the Host. */
export type NotAnswered =
  | { readonly _tag: "Refused"; readonly reason: AnswerRefusal }
  | ConnectionFailure;

/** Why a change of what the Session is set to was not made: the Host refused it, or it did not reach the Host. */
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
): boolean =>
  unsaved(record, pending).length > 0 || (record?.turns ?? []).some((turn) => turn.end === null);

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const connectionFailureOf = (failure: {
  readonly _tag: "AccessRefused" | "RpcClientError";
  readonly message: string;
}): ConnectionFailure =>
  failure._tag === "AccessRefused"
    ? { _tag: "AccessRefused", detail: failure.message }
    : { _tag: "NotReached", detail: failure.message };

const notSentOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly reason: SendRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotSent =>
  failure._tag === "SendRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const notAnsweredOf = (
  failure:
    | { readonly _tag: "AnswerRefused"; readonly reason: AnswerRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
): NotAnswered =>
  failure._tag === "AnswerRefused"
    ? { _tag: "Refused", reason: failure.reason }
    : connectionFailureOf(failure);

const notChangedOf = (
  failure:
    | { readonly _tag: "SettingsRefused"; readonly reason: SettingsRefusal }
    | { readonly _tag: "AccessRefused" | "RpcClientError"; readonly message: string },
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
              Effect.mapError(notSentOf),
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
 * The atoms of one open Session. `record`, `settings` and `changedTurns`, the Session's Turns
 * that changed files, are followed while the Session is shown; `draft` is kept for the page's
 * life, and so are its `attached` images, as `makeAttachedAtoms` says. `pending` holds every
 * message `send` was given on this page, with the images attached as it was given, also once
 * the Host saved it; `send` takes a message off it only when `SendMessage` fails or is cut
 * off, and then puts its text and images back together into a box that holds neither.
 * `send` takes the message as the box holds it, once every attached image is stored, and
 * empties the box. `stoppingTasks` holds every Background Task whose stop
 * `stopTask` or `stopAllTasks` asked for on this page, until the request that first asked for
 * it fails; a task the Harness has stopped is closed and shows no more. `panel` says where the diff panel stands, and
 * `todoListOpen` and `backgroundTasksOpen` whether the docked todo list and the docked list of
 * Background Tasks are opened, and `openTaskRows` which Background Tasks' rows are, all for the
 * page's life;
 * `changeLines` asks the Host for a Turn's lines while the panel shows them.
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
