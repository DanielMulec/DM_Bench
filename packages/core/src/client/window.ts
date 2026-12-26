/**
 * The Window's state and what the frame of the interface does with it: connecting to the
 * Host the Shell names, opening the Session the page's address names or the one that
 * changed last, picking a folder and starting a new Session. Effect code, with no React,
 * so that another interface can use it as it is.
 */
import { Context, Deferred, Effect, Layer, Option, Semaphore, SubscriptionRef } from "effect";

import type { HostId, ProjectId, Session } from "../shapes.ts";
import { connectToHost } from "./connection.ts";
import type { HostClient } from "./connection.ts";
import {
  heldProject,
  heldSession,
  holdListing,
  holdSession,
  latestSession,
  nothingHeld,
} from "./held.ts";
import type { Held, HeldProject, HeldSession, SessionRef } from "./held.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";

export type WindowState =
  | { readonly _tag: "Connecting" }
  | { readonly _tag: "Unreachable"; readonly reason: string }
  | {
      readonly _tag: "Connected";
      readonly hostId: HostId;
      readonly held: Held;
      readonly open: Option.Option<SessionRef>;
      /** Why the last thing the user asked for did not happen. */
      readonly refusal: Option.Option<string>;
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

const reasonOf = (error: { readonly _tag: string; readonly message?: string }): string =>
  error.message === undefined || error.message === "" ? error._tag : error.message;

interface ProjectOfSession {
  readonly id: ProjectId;
  readonly folder: string;
}

const held = (hostId: HostId, project: ProjectOfSession, session: Session) => ({
  project: { ref: { hostId, projectId: project.id }, folder: project.folder },
  session: {
    ref: { hostId, sessionId: session.id },
    project: { hostId, projectId: session.projectId },
    changedAt: session.changedAt,
  },
});

interface Connected {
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
        const { id: hostId } = yield* client.DescribeHost();
        const holding = holdListing(nothingHeld, hostId, yield* client.ListProjects());
        const named = yield* address.read;
        const open = Option.filter(named, (ref) => Option.isSome(heldSession(holding, ref))).pipe(
          Option.orElse(() => Option.map(latestSession(holding, hostId), (session) => session.ref)),
        );
        yield* SubscriptionRef.set(state, {
          _tag: "Connected",
          hostId,
          held: holding,
          open,
          refusal: Option.none(),
        });
        yield* address.show(open);
        yield* Deferred.succeed(connection, { client, hostId });
      }).pipe(
        Effect.catch((error) =>
          SubscriptionRef.set(state, { _tag: "Unreachable", reason: reasonOf(error) }),
        ),
      );
      yield* Effect.forkScoped(connect);

      const opened = (hostId: HostId, project: ProjectOfSession, session: Session) => {
        const entry = held(hostId, project, session);
        return Effect.andThen(
          SubscriptionRef.update(state, (current) =>
            current._tag === "Connected"
              ? {
                  ...current,
                  held: holdSession(current.held, entry.project, entry.session),
                  open: Option.some(entry.session.ref),
                  refusal: Option.none(),
                }
              : current,
          ),
          address.show(Option.some(entry.session.ref)),
        );
      };

      const refused = (error: { readonly _tag: string; readonly message?: string }) =>
        SubscriptionRef.update(state, (current) =>
          current._tag === "Connected"
            ? { ...current, refusal: Option.some(reasonOf(error)) }
            : current,
        );

      const asked = <E extends { readonly _tag: string; readonly message?: string }>(
        effect: Effect.Effect<void, E>,
      ) => oneAtATime.withPermit(Effect.catch(effect, refused));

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
          const project = { id: projectId, folder: open.value.project.folder };
          yield* opened(hostId, project, session);
        }),
      );

      return { state, pickFolder, startSession };
    }),
  );
}
