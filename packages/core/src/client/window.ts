/**
 * The Window's state and what the frame of the interface does with it: connecting to the
 * Host the Shell names, following its list of Projects and Sessions, opening the Session the
 * page's address names or the one with the newest activity, opening another Session, picking
 * a folder, starting a new Session and renaming one. Effect code, with no React, so that
 * another interface can use it as it is.
 */
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import type {
  HarnessDescription,
  HostId,
  ListUpdate,
  Project,
  ProjectId,
  RenameRefusal,
  SessionRow,
} from "../shapes.ts";
import { connectToHost, whileConnectionLost } from "./connection.ts";
import type { HostClient } from "./connection.ts";
import {
  heldProject,
  heldProjectOf,
  heldSession,
  heldSessionOf,
  heldWith,
  holdAnswered,
  latestSession,
  nothingHeld,
} from "./held.ts";
import type { Held, HeldProject, HeldSession, SessionRef } from "./held.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";

/**
 * Why the Window cannot reach its Host, or why what the user asked for did not happen. The
 * frame says it in the interface's own words, with the detail as it was reported.
 */
export type Problem =
  | { readonly _tag: "NoShellChannel" }
  | { readonly _tag: "ShellFailed"; readonly detail: string }
  | { readonly _tag: "HostRefused"; readonly detail: string }
  | { readonly _tag: "ProjectGone" }
  | { readonly _tag: "RenameRefused"; readonly reason: RenameRefusal }
  | { readonly _tag: "HostUnreachable"; readonly detail: string };

export type WindowState =
  | { readonly _tag: "Connecting" }
  | { readonly _tag: "Unreachable"; readonly problem: Problem }
  | {
      readonly _tag: "Connected";
      readonly hostId: HostId;
      /** The Harness that sending a message reaches, or null when the Host has none. */
      readonly harness: HarnessDescription | null;
      readonly held: Held;
      readonly open: Option.Option<SessionRef>;
      /** Why the last thing the user asked for did not happen. */
      readonly refusal: Option.Option<Problem>;
    };

export const connecting: WindowState = { _tag: "Connecting" };

export interface OpenSession {
  readonly session: HeldSession;
  readonly project: HeldProject;
}

/** The open Session with its Project, when a Session is open. */
export const openSession = (state: WindowState): Option.Option<OpenSession> => {
  if (state._tag !== "Connected") {
    return Option.none();
  }
  return Option.flatMap(state.open, (ref) =>
    Option.flatMap(heldSession(state.held, ref), (session) =>
      Option.map(heldProject(state.held, session.project), (project) => ({ session, project })),
    ),
  );
};

// What the Shell's channel, the Host and the connection fail with.
type Failure =
  | { readonly _tag: "NoShellChannel" }
  | { readonly _tag: "ShellFailed"; readonly detail: string }
  | { readonly _tag: "FolderRefused" | "AccessRefused"; readonly message: string }
  | { readonly _tag: "RenameRefused"; readonly reason: RenameRefusal }
  | { readonly _tag: "ProjectNotFound" }
  | { readonly _tag: "RpcClientError"; readonly message: string };

const problemOf = (failure: Failure): Problem => {
  switch (failure._tag) {
    case "NoShellChannel":
      return { _tag: "NoShellChannel" };
    case "ProjectNotFound":
      return { _tag: "ProjectGone" };
    case "ShellFailed":
      return { _tag: "ShellFailed", detail: failure.detail };
    case "RenameRefused":
      return { _tag: "RenameRefused", reason: failure.reason };
    case "FolderRefused":
    case "AccessRefused":
      return { _tag: "HostRefused", detail: failure.message };
    case "RpcClientError":
      return { _tag: "HostUnreachable", detail: failure.message };
  }
};

/** The connection to the Host, with the Host's id. */
export interface Connected {
  readonly client: HostClient;
  readonly hostId: HostId;
}

export class WindowClient extends Context.Service<
  WindowClient,
  {
    readonly state: SubscriptionRef.SubscriptionRef<WindowState>;
    /** Lets the user pick a folder, and opens a new Session in its Project. */
    readonly pickFolder: Effect.Effect<void>;
    /** Starts a new Session in the Project and opens it. */
    readonly startSession: (projectId: ProjectId) => Effect.Effect<void>;
    /**
     * Asks the Host to give the Session the title the user wrote. The list shows the new
     * title once the Host reports it; a rename the Host refuses or that does not reach it
     * leaves the row as it was, and the refusal says why.
     */
    readonly rename: (ref: SessionRef, title: string) => Effect.Effect<void>;
    /**
     * Opens a Session the list holds in place of the open one, and names it in the page's
     * address.
     */
    readonly open: (ref: SessionRef) => Effect.Effect<void>;
    /** The connection to the Host, once it is made; a Module reaches the Host through it. */
    readonly connection: Effect.Effect<Connected>;
  }
>()("dm-bench/core/client/WindowClient") {
  static readonly layer = Layer.effect(WindowClient)(
    Effect.gen(function* () {
      const shell = yield* Shell;
      const address = yield* PageAddress;
      const state = yield* SubscriptionRef.make(connecting);
      const connection = yield* Deferred.make<Connected>();
      // One thing the user asked for at a time, in the order asked.
      const oneAtATime = yield* Semaphore.make(1);
      // One rename at a time, in the order asked, so that what the frame says of a rename is
      // about the last one answered.
      const renamesInTurn = yield* Semaphore.make(1);

      // Each update of the list is applied to what is held. The first one connects the
      // Window and opens the Session the address names, if the list holds it, or else the one
      // with the newest activity.
      const told = (
        connected: Connected,
        harness: HarnessDescription | null,
        named: Option.Option<SessionRef>,
        update: ListUpdate,
      ) =>
        Effect.gen(function* () {
          const { hostId } = connected;
          const first = yield* SubscriptionRef.modify(
            state,
            (current): readonly [Option.Option<Option.Option<SessionRef>>, WindowState] => {
              if (current._tag === "Connected") {
                return [
                  Option.none(),
                  { ...current, held: heldWith(current.held, hostId, update) },
                ];
              }
              const held = heldWith(nothingHeld, hostId, update);
              const open = Option.filter(named, (ref) =>
                Option.isSome(heldSession(held, ref)),
              ).pipe(
                Option.orElse(() =>
                  Option.map(latestSession(held, hostId), (session) => session.ref),
                ),
              );
              return [
                Option.some(open),
                { _tag: "Connected", hostId, harness, held, open, refusal: Option.none() },
              ];
            },
          );
          if (Option.isSome(first)) {
            yield* address.show(first.value);
            yield* Deferred.succeed(connection, connected);
          }
        });

      const connect = Effect.gen(function* () {
        const client = yield* connectToHost(yield* shell.hostAddress);
        const { harness, id: hostId } = yield* client.DescribeHost();
        const named = yield* address.read;
        // Subscribed anew after a lost connection, which gives the whole list again.
        yield* client.OpenList().pipe(
          Stream.retry(whileConnectionLost),
          Stream.runForEach((update) => told({ client, hostId }, harness, named, update)),
        );
      }).pipe(
        Effect.catch((error) =>
          SubscriptionRef.set(state, { _tag: "Unreachable", problem: problemOf(error) }),
        ),
      );
      yield* Effect.forkScoped(connect);

      // Opens the Session, holding with it what `hold` adds to what is held, and names it in
      // the address once it is open.
      const show = (ref: SessionRef, hold: (held: Held) => Held = (held) => held) =>
        Effect.flatMap(
          SubscriptionRef.modify(state, (current): readonly [boolean, WindowState] =>
            current._tag === "Connected"
              ? [
                  true,
                  {
                    ...current,
                    held: hold(current.held),
                    open: Option.some(ref),
                    refusal: Option.none(),
                  },
                ]
              : [false, current],
          ),
          (shown) => (shown ? address.show(Option.some(ref)) : Effect.void),
        );

      // A Session the Host started is shown at once, also before the list has told it.
      const opened = (hostId: HostId, row: SessionRow, project?: Project) => {
        const session = heldSessionOf(hostId, row);
        const answered = {
          session,
          ...(project === undefined ? null : { project: heldProjectOf(hostId, project) }),
        };
        return show(session.ref, (held) => holdAnswered(held, answered));
      };

      const refused = (failure: Failure) =>
        SubscriptionRef.update(state, (current) =>
          current._tag === "Connected"
            ? { ...current, refusal: Option.some(problemOf(failure)) }
            : current,
        );

      const asked = <E extends Failure>(effect: Effect.Effect<void, E>) =>
        oneAtATime.withPermit(Effect.catch(effect, refused));

      const pickFolder = asked(
        Effect.gen(function* () {
          const folder = yield* shell.pickFolder;
          if (Option.isNone(folder)) {
            return;
          }
          const { client, hostId } = yield* Deferred.await(connection);
          const project = yield* client.ProjectForFolder({ folder: folder.value });
          const row = yield* client.StartSession({ projectId: project.id });
          yield* opened(hostId, row, project);
        }),
      );

      const startSession = (projectId: ProjectId) =>
        asked(
          Effect.gen(function* () {
            const { client, hostId } = yield* Deferred.await(connection);
            yield* opened(hostId, yield* client.StartSession({ projectId }));
          }),
        );

      // Not in turn with the rest the user asked for: a rename waits for no folder picker. A
      // rename the Host took ends what the frame said of an earlier one.
      const rename = (ref: SessionRef, title: string) =>
        renamesInTurn.withPermit(
          Effect.gen(function* () {
            const { client } = yield* Deferred.await(connection);
            yield* client.RenameSession({ sessionId: ref.sessionId, title });
            yield* SubscriptionRef.update(state, (current) =>
              current._tag === "Connected" ? { ...current, refusal: Option.none() } : current,
            );
          }).pipe(Effect.catch(refused)),
        );

      return {
        state,
        pickFolder,
        startSession,
        rename,
        // In its turn among what the user asked for, so that a Session that is still being
        // started does not take the place of one opened later.
        open: (ref) => oneAtATime.withPermit(show(ref)),
        connection: Deferred.await(connection),
      };
    }),
  );
}
