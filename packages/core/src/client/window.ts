/**
 * The Window's state and what the frame of the interface does with it: connecting to the
 * Host the Shell names, following its list of Projects and Sessions, opening at start the
 * Session the page's address names, else the one its browser storage keeps for that Host,
 * else the one with the newest activity, opening another Session and keeping it, picking
 * a folder, starting a new Session, renaming and deleting one, and opening the next Session
 * of its Project when the open one is gone; following whether the Window is
 * visible and in front, and telling the Host that the open Session was seen while it is;
 * following DM Bench's own settings and changing them; and asking for a system notification
 * for what the list reports while notifications are on and the Window is not in front, and
 * opening the Session of a notification the user clicked. Effect code, with no React, so
 * that another interface can use it as it is.
 */
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import type {
  BenchSettings,
  BenchSettingsChange,
  HarnessDescription,
  HostId,
  ListUpdate,
  Project,
  ProjectId,
  RenameRefusal,
  SessionRow,
  TurnId,
} from "../shapes.ts";
import { BrowserStorage } from "./browser-storage.ts";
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
  sessionKey,
  stillOpen,
} from "./held.ts";
import type { Held, HeldProject, HeldSession, SessionRef } from "./held.ts";
import { noRequestsNotified, Notifier, notificationsFor, sessionTagged } from "./notifications.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";
import type { SystemNotification } from "./shell.ts";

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

/**
 * The Session the user sees now: the open one, while the Window is visible and in front.
 */
export const seenSession = (state: WindowState, inFront: boolean): Option.Option<SessionRef> =>
  inFront && state._tag === "Connected" ? state.open : Option.none();

/** A telling that the user sees a Session: as it shows, with its newest Turn that ended. */
interface Sighting {
  readonly ref: SessionRef;
  readonly endedTurn: TurnId | null;
}

// What the user sees now, if anything: the Session the Window shows in front, with its newest
// Turn that ended, so that the Host is told again when a Turn ends while the user sees it.
const sightingNow = (state: WindowState, inFront: boolean): Option.Option<Sighting> =>
  Option.map(seenSession(state, inFront), (ref) => ({
    ref,
    endedTurn:
      state._tag === "Connected"
        ? (Option.getOrUndefined(heldSession(state.held, ref))?.turnEnd?.turn ?? null)
        : null,
  }));

const sameOpen = (a: Option.Option<SessionRef>, b: Option.Option<SessionRef>): boolean =>
  Option.isSome(a) && Option.isSome(b)
    ? sessionKey(a.value) === sessionKey(b.value)
    : Option.isNone(a) && Option.isNone(b);

/**
 * The Session the Window opens at start: the first of those named, in their order, that the
 * list holds; else the one of the Host with the newest activity; else none.
 */
const openAtStart = (
  held: Held,
  hostId: HostId,
  named: ReadonlyArray<SessionRef>,
): Option.Option<SessionRef> =>
  Option.fromUndefinedOr(named.find((ref) => Option.isSome(heldSession(held, ref)))).pipe(
    Option.orElse(() => Option.map(latestSession(held, hostId), (session) => session.ref)),
  );

/**
 * Whether notifications are on, as the Window takes it: while they are, the run they are in,
 * a new one each time they turn on; none while they are off, and none while the Host has not
 * reported them since the Window connected or since the connection was lost. The runs that
 * began are counted, so that no run comes twice.
 */
interface Notifying {
  readonly run: Option.Option<number>;
  readonly runsBegun: number;
}

const notNotifying: Notifying = { run: Option.none(), runsBegun: 0 };

// What the Host reported of notifications: a new run when they turn on, the same run while
// they stay on, and none while they are off.
const notifyingAfter = (was: Notifying, settings: BenchSettings): Notifying => {
  if (!settings.notifications) {
    return { ...was, run: Option.none() };
  }
  return Option.isSome(was.run)
    ? was
    : { run: Option.some(was.runsBegun + 1), runsBegun: was.runsBegun + 1 };
};

/** A notification asked for, in the run of notifications it was asked for in. */
interface Asked {
  readonly notification: SystemNotification;
  readonly run: number;
}

const sameSighting = (a: Option.Option<Sighting>, b: Option.Option<Sighting>): boolean =>
  sameOpen(
    Option.map(a, (sighting) => sighting.ref),
    Option.map(b, (sighting) => sighting.ref),
  ) && Option.getOrUndefined(a)?.endedTurn === Option.getOrUndefined(b)?.endedTurn;

/** How long the Window waits for the Host to take a telling that a Session was seen. */
const tellingLimit = Duration.seconds(10);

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
    /** Whether the Window is visible and in front, as the Shell tells it. */
    readonly inFront: SubscriptionRef.SubscriptionRef<boolean>;
    /** DM Bench's own settings, as the Host reported them last, or none while it has not. */
    readonly benchSettings: SubscriptionRef.SubscriptionRef<Option.Option<BenchSettings>>;
    /**
     * Asks the Host to change DM Bench's own settings. They show the change once the Host
     * reports it; a change that does not reach the Host leaves them as they were, and the
     * refusal says why.
     */
    readonly changeBenchSettings: (change: BenchSettingsChange) => Effect.Effect<void>;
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
     * Asks the Host to delete the Session. The list shows it gone once the Host reports it,
     * and the open Session gone opens its Project's next one; a delete that does not reach
     * the Host leaves the row as it was, and the refusal says why.
     */
    readonly delete: (ref: SessionRef) => Effect.Effect<void>;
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
      const notifier = yield* Notifier;
      const address = yield* PageAddress;
      const storage = yield* BrowserStorage;
      const state = yield* SubscriptionRef.make(connecting);
      const connection = yield* Deferred.make<Connected>();
      // One thing the user asked for at a time, in the order asked.
      const oneAtATime = yield* Semaphore.make(1);
      // One rename or delete at a time, in the order asked, so that what the frame says of one
      // is about the last one answered.
      const rowRequestsInTurn = yield* Semaphore.make(1);
      // Each change of the open Session together with naming it in the address and keeping it
      // in the browser storage, so that both always name the Session opened last.
      const opening = yield* Semaphore.make(1);
      // Kept first, so that an address that cannot be changed never stops the keeping.
      const nameAndKeep = (open: Option.Option<SessionRef>) =>
        Effect.andThen(
          Option.match(open, { onNone: () => Effect.void, onSome: storage.keepOpen }),
          address.show(open),
        );
      // A change of the state, and naming and keeping the Session it opened, if it opened one,
      // as one step under the permit, which no interruption splits: a click that a later one
      // interrupts never leaves the address and the storage behind the state.
      const changeOpen = <A>(
        change: Effect.Effect<A>,
        opened: (result: A) => Option.Option<Option.Option<SessionRef>>,
      ) =>
        opening.withPermit(
          Effect.uninterruptible(
            Effect.tap(change, (result) =>
              Option.match(opened(result), { onNone: () => Effect.void, onSome: nameAndKeep }),
            ),
          ),
        );

      // The settings as the Host reported them last, which the switch shows, also while the
      // connection is lost.
      const benchSettings = yield* SubscriptionRef.make<Option.Option<BenchSettings>>(
        Option.none(),
      );
      // Notifications count as on only while the Host has reported them on since the Window
      // last connected, so that one switched off never shows before the Host has said so,
      // and none shows that was asked for before they were last switched off.
      const notifying = yield* Ref.make(notNotifying);
      // One change of the settings at a time, in the order asked, so that what the frame says
      // of a change is about the last one answered.
      const settingsInTurn = yield* Semaphore.make(1);

      // A Window whose Shell cannot tell whether it is in front is taken as not in front.
      const inFront = yield* SubscriptionRef.make(false);
      yield* shell.windowInFront.pipe(
        Stream.runForEach((told) => SubscriptionRef.set(inFront, told)),
        Effect.catch(() => SubscriptionRef.set(inFront, false)),
        Effect.forkScoped,
      );

      // The notifications asked for, shown one at a time in the order asked, so that a slow
      // Shell never holds up the list; of those that wait, the newest are kept. One that
      // waited until the Window came to the front, or past the run of notifications it was
      // asked for in, as when they were switched off meanwhile, is not shown: the sidebar's
      // marks tell.
      const notifications = yield* Queue.sliding<Asked>(16);
      yield* Stream.fromQueue(notifications).pipe(
        Stream.runForEach(({ notification, run }) =>
          Effect.flatMap(
            Effect.all([SubscriptionRef.get(inFront), Ref.get(notifying)]),
            ([front, now]) =>
              front || !Option.contains(now.run, run) ? Effect.void : notifier.show(notification),
          ),
        ),
        Effect.forkScoped,
      );
      // Read and changed only by the list's one fiber, in the order of its updates.
      const notified = yield* Ref.make(noRequestsNotified);

      // Each update of the list is applied to what is held. The first one connects the
      // Window and opens the Session it opens at start, of those the address and the browser
      // storage name. A later one that takes the open Session away, as its delete, here or by
      // another Client, opens the next Session of its Project, with no notice; and it asks for
      // the notifications it is worth while notifications are on and the Window is not in
      // front.
      const told = (
        connected: Connected,
        harness: HarnessDescription | null,
        atStart: ReadonlyArray<SessionRef>,
        update: ListUpdate,
      ) =>
        Effect.gen(function* () {
          const { hostId } = connected;
          const changed = SubscriptionRef.modify(
            state,
            (
              current,
            ): readonly [
              readonly [Option.Option<Option.Option<SessionRef>>, Option.Option<Held>],
              WindowState,
            ] => {
              if (current._tag === "Connected") {
                const held = heldWith(current.held, hostId, update);
                const open = stillOpen(current.held, held, current.open);
                const moved = !sameOpen(open, current.open);
                return [
                  [moved ? Option.some(open) : Option.none(), Option.some(current.held)],
                  { ...current, held, open },
                ];
              }
              const held = heldWith(nothingHeld, hostId, update);
              const open = openAtStart(held, hostId, atStart);
              return [
                [Option.some(open), Option.none()],
                { _tag: "Connected", hostId, harness, held, open, refusal: Option.none() },
              ];
            },
          );
          const [, before] = yield* changeOpen(changed, ([opened]) => opened);
          if (Option.isNone(before)) {
            yield* Deferred.succeed(connection, connected);
          }
          const { run } = yield* Ref.get(notifying);
          if (
            Option.isSome(before) &&
            Option.isSome(run) &&
            !(yield* SubscriptionRef.get(inFront))
          ) {
            const asked = yield* Ref.modify(notified, (was) =>
              notificationsFor(before.value, was, hostId, update),
            );
            yield* Queue.offerAll(
              notifications,
              asked.map((notification) => ({ notification, run: run.value })),
            );
          }
        });

      const connect = Effect.gen(function* () {
        const client = yield* connectToHost(yield* shell.hostAddress);
        const { harness, id: hostId } = yield* client.DescribeHost();
        const atStart = [
          ...Option.toArray(yield* address.read),
          ...Option.toArray(yield* storage.openSession(hostId)),
        ];
        // Subscribed anew after a lost connection, which gives the settings again. While the
        // connection is lost, and once the settings cannot be followed, nothing notifies;
        // the switch shows them as the Host reported them last. What notifies is changed
        // before what the switch shows, so that the switch never shows notifications on
        // before they are.
        const lost = Ref.update(notifying, (was) => ({ ...was, run: Option.none() }));
        yield* client.OpenBenchSettings().pipe(
          Stream.tapError(() => lost),
          Stream.retry(whileConnectionLost),
          Stream.runForEach((settings) =>
            Effect.andThen(
              Ref.update(notifying, (was) => notifyingAfter(was, settings)),
              SubscriptionRef.set(benchSettings, Option.some(settings)),
            ),
          ),
          Effect.ignore({ log: "Warn", message: "DM Bench's own settings cannot be followed" }),
          Effect.forkScoped,
        );
        // Subscribed anew after a lost connection, which gives the whole list again.
        yield* client.OpenList().pipe(
          Stream.retry(whileConnectionLost),
          Stream.runForEach((update) => told({ client, hostId }, harness, atStart, update)),
        );
      }).pipe(
        Effect.catch((error) =>
          SubscriptionRef.set(state, { _tag: "Unreachable", problem: problemOf(error) }),
        ),
      );
      yield* Effect.forkScoped(connect);

      // The Host is told that the open Session was seen while the Window is visible and in
      // front: when it is opened there, when the Window comes to the front with it open, and
      // when its Turn ends while it is shown there. A telling that does not reach the Host in
      // time is not made again: telling it is no work the Window owes.
      const tell = ({ endedTurn, ref }: Sighting) =>
        Deferred.await(connection).pipe(
          Effect.flatMap(({ client }) =>
            client.TellSessionSeen({ sessionId: ref.sessionId, endedTurn }),
          ),
          Effect.timeout(tellingLimit),
          Effect.ignore({ log: "Warn", message: "The Host was not told that a Session was seen" }),
        );
      yield* Stream.zipLatest(
        SubscriptionRef.changes(state),
        SubscriptionRef.changes(inFront),
      ).pipe(
        Stream.map(([current, front]) => sightingNow(current, front)),
        Stream.changesWith(sameSighting),
        Stream.runForEach((sighting) =>
          Option.isSome(sighting) ? tell(sighting.value) : Effect.void,
        ),
        Effect.forkScoped,
      );

      // Opens the Session, holding with it what `hold` adds to what is held, and names it in
      // the address and keeps it in the browser storage once it is open. A Session that is not
      // held then, as one the list told gone while the open waited its turn, is not opened.
      const show = (ref: SessionRef, hold: (held: Held) => Held = (held) => held) =>
        changeOpen(
          SubscriptionRef.modify(state, (current): readonly [boolean, WindowState] => {
            if (current._tag !== "Connected") {
              return [false, current];
            }
            const held = hold(current.held);
            return Option.isSome(heldSession(held, ref))
              ? [true, { ...current, held, open: Option.some(ref), refusal: Option.none() }]
              : [false, { ...current, held }];
          }),
          (shown) => (shown ? Option.some(Option.some(ref)) : Option.none()),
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

      // A request of the Host in its turn among those of its kind, and not with the rest the
      // user asked for, so that it waits for no folder picker. One the Host took ends what
      // the frame said of an earlier one; one it refused or that did not reach it says why.
      const askedInTurn = <E extends Failure>(
        inTurn: Semaphore.Semaphore,
        ask: (client: HostClient) => Effect.Effect<void, E>,
      ) =>
        inTurn.withPermit(
          Effect.gen(function* () {
            const { client } = yield* Deferred.await(connection);
            yield* ask(client);
            yield* SubscriptionRef.update(state, (current) =>
              current._tag === "Connected" ? { ...current, refusal: Option.none() } : current,
            );
          }).pipe(Effect.catch(refused)),
        );

      const rename = (ref: SessionRef, title: string) =>
        askedInTurn(rowRequestsInTurn, (client) =>
          client.RenameSession({ sessionId: ref.sessionId, title }),
        );

      const deleteSession = (ref: SessionRef) =>
        askedInTurn(rowRequestsInTurn, (client) =>
          client.DeleteSession({ sessionId: ref.sessionId }),
        );

      const changeBenchSettings = (change: BenchSettingsChange) =>
        askedInTurn(settingsInTurn, (client) => client.ChangeBenchSettings(change));

      // A click on a notification opens the Session its tag stands for, in its turn among
      // what the user asked for, as the list holds it then; the Shell has brought the Window
      // to the front already. A tag of a Session the list does not hold opens nothing.
      const clicked = (tag: string) =>
        oneAtATime.withPermit(
          Effect.flatMap(SubscriptionRef.get(state), (current) =>
            current._tag === "Connected"
              ? Option.match(sessionTagged(current.held, tag), {
                  onNone: () => Effect.void,
                  onSome: (ref) => show(ref),
                })
              : Effect.void,
          ),
        );
      yield* notifier.clicks.pipe(Stream.runForEach(clicked), Effect.forkScoped);

      return {
        state,
        inFront,
        benchSettings,
        changeBenchSettings,
        pickFolder,
        startSession,
        rename,
        delete: deleteSession,
        // In its turn among what the user asked for, so that a Session that is still being
        // started does not take the place of one opened later.
        open: (ref) => oneAtATime.withPermit(show(ref)),
        connection: Deferred.await(connection),
      };
    }),
  );
}
