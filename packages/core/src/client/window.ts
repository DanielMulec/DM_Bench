/**
 * The Window's state and what the frame of the interface does with it: connecting to the
 * Host the Shell names, opening the Session the page's address names or the one that
 * changed last, picking a folder and starting a new Session. Effect code, with no React,
 * so that another interface can use it as it is.
 */
import { Context, Deferred, Effect, Layer, Option, Semaphore, SubscriptionRef } from "effect";

import type { HarnessDescription, HostId, ProjectId, Session } from "../shapes.ts";
import { connectToHost } from "./connection.ts";
import type { HostClient } from "./connection.ts";
import {
  heldProject,
  heldProjectOf,
  heldSession,
  heldSessionOf,
  holdListing,
  holdSession,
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
    /** Starts another Session in the open Session's Project and opens it. */
    readonly startSession: Effect.Effect<void>;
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

      const connect = Effect.gen(function* () {
        const client = yield* connectToHost(yield* shell.hostAddress);
        const { harness, id: hostId } = yield* client.DescribeHost();
        const holding = holdListing(nothingHeld, hostId, yield* client.ListProjects());
        const named = yield* address.read;
        const open = Option.filter(named, (ref) => Option.isSome(heldSession(holding, ref))).pipe(
          Option.orElse(() => Option.map(latestSession(holding, hostId), (session) => session.ref)),
        );
        yield* SubscriptionRef.set(state, {
          _tag: "Connected",
          hostId,
          harness,
          held: holding,
          open,
          refusal: Option.none(),
        });
        yield* address.show(open);
        yield* Deferred.succeed(connection, { client, hostId });
      }).pipe(
        Effect.catch((error) =>
          SubscriptionRef.set(state, { _tag: "Unreachable", problem: problemOf(error) }),
        ),
      );
      yield* Effect.forkScoped(connect);

      const opened = (
        hostId: HostId,
        project: { readonly id: ProjectId; readonly folder: string },
        session: Session,
      ) => {
        const heldProjectEntry = heldProjectOf(hostId, project);
        const heldSessionEntry = heldSessionOf(hostId, session);
        return Effect.andThen(
          SubscriptionRef.update(state, (current) =>
            current._tag === "Connected"
              ? {
                  ...current,
                  held: holdSession(current.held, heldProjectEntry, heldSessionEntry),
                  open: Option.some(heldSessionEntry.ref),
                  refusal: Option.none(),
                }
              : current,
          ),
          address.show(Option.some(heldSessionEntry.ref)),
        );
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
          const session = yield* client.StartSession({ projectId: project.id });
          yield* opened(hostId, project, session);
        }),
      );

      const startSession = asked(
        Effect.gen(function* () {
          const { client, hostId } = yield* Deferred.await(connection);
          const open = openSession(yield* SubscriptionRef.get(state));
          if (Option.isNone(open)) {
            return;
          }
          const projectId = open.value.project.ref.projectId;
          const session = yield* client.StartSession({ projectId });
          yield* opened(hostId, { id: projectId, folder: open.value.project.folder }, session);
        }),
      );

      return { state, pickFolder, startSession, connection: Deferred.await(connection) };
    }),
  );
}
