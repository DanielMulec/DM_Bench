import {
  Context,
  Deferred,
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
  SessionRow,
} from "../shapes.ts";
import { BrowserStorage } from "./browser-storage.ts";
import { connectToHost, whileConnectionLost } from "./connection.ts";
import type { HostClient } from "./connection.ts";
import { hostImagesOf } from "./images.ts";
import type { HostImages } from "./images.ts";
import {
  heldProjectOf,
  heldSession,
  heldSessionOf,
  heldWith,
  holdAnswered,
  nothingHeld,
  stillOpen,
} from "./held.ts";
import type { Held, SessionRef } from "./held.ts";
import { noRequestsNotified, Notifier, notificationsFor, sessionTagged } from "./notifications.ts";
import { PageAddress } from "./page-address.ts";
import { Shell } from "./shell.ts";
import {
  notifyingAfter,
  notNotifying,
  sameSighting,
  sightingNow,
  tellingLimit,
} from "./window-notifying.ts";
import type { QueuedNotification, Sighting } from "./window-notifying.ts";
import { connecting, openAtStart, problemOf, sameOpen } from "./window-state.ts";
import type { Failure, WindowState } from "./window-state.ts";

/** The connection to the Host, with the Host's id, and its images over HTTP. */
export interface Connected {
  readonly client: HostClient;
  readonly hostId: HostId;
  readonly images: HostImages;
}

/**
 * The Window's state and what the frame of the interface does with it. It connects to the
 * Host the Shell names and follows its list of Projects and Sessions. The list's first update
 * opens the Session the page's address names, else the one the browser storage keeps for that
 * Host, else the one with the newest activity; a later update that takes the open Session
 * away, as its delete, here or by another Client, opens the next Session of its Project, with
 * no notice.
 *
 * While the Window is visible and in front, the Host is told that the open Session was seen:
 * when it is opened there, when the Window comes to the front with it open, and when its Turn
 * ends while it is shown there. A telling that does not reach the Host in time is not made
 * again.
 *
 * While notifications are on and the Window is not in front, each update of the list asks
 * for the system notifications it is worth. They are shown one at a time in the order asked,
 * without holding up the list, and of those that wait the newest are kept. One still waiting
 * when the Window comes to the front, notifications turn off or the connection is lost is not
 * shown: the sidebar's marks tell. A click on a notification opens the
 * Session its tag stands for, in its turn among what the user asked for, as the list holds it
 * then; a tag of a Session the list does not hold opens nothing.
 */
export class WindowClient extends Context.Service<
  WindowClient,
  {
    readonly state: SubscriptionRef.SubscriptionRef<WindowState>;
    /**
     * Whether the Window is visible and in front, as the Shell tells it. A Window whose Shell
     * cannot tell is taken as not in front.
     */
    readonly inFront: SubscriptionRef.SubscriptionRef<boolean>;
    /**
     * DM Bench's own settings, as the Host reported them last, or none while it has not; while
     * the connection is lost they stay as reported last. Notifications count as on only while
     * the Host has reported them on since the Window last connected, so none is shown while the
     * connection is lost, and these settings never show them on before the Window takes them
     * as on.
     */
    readonly benchSettings: SubscriptionRef.SubscriptionRef<Option.Option<BenchSettings>>;
    /**
     * Asks the Host to change DM Bench's own settings, one change at a time in the order
     * asked, so that the refusal is about the last one answered. They show the change once the
     * Host reports it; a change that does not reach the Host leaves them as they were, and the
     * refusal says why.
     */
    readonly changeBenchSettings: (change: BenchSettingsChange) => Effect.Effect<void>;
    /** Lets the user pick a folder, and opens a new Session in its Project. */
    readonly pickFolder: Effect.Effect<void>;
    /**
     * Starts a new Session in the Project and opens it, also before the list has told it.
     */
    readonly startSession: (projectId: ProjectId) => Effect.Effect<void>;
    /**
     * Asks the Host to give the Session the title the user wrote, in turn with the other
     * renames and deletes and not behind a folder picker, so that the refusal is about the
     * last one answered. The list shows the new title once the Host reports it; a rename the
     * Host refuses or that does not reach it leaves the row as it was, and the refusal says
     * why.
     */
    readonly rename: (ref: SessionRef, title: string) => Effect.Effect<void>;
    /**
     * Asks the Host to delete the Session, in turn with the other renames and deletes. The
     * list shows it gone once the Host reports it, and the open Session gone opens its
     * Project's next one; a delete that does not reach the Host leaves the row as it was, and
     * the refusal says why.
     */
    readonly delete: (ref: SessionRef) => Effect.Effect<void>;
    /**
     * Opens a Session the list holds in place of the open one, in its turn among what the user
     * asked for, so that a Session still being started does not take the place of one opened
     * later. It keeps the Session in the browser storage before it names it in the page's
     * address, so that an address that cannot be changed does not keep it from being stored; a
     * storage write that fails is only logged. It finishes both also when a later open
     * interrupts it, so that of the opens that succeed the one opened last is named. A Session
     * the list no longer holds when its turn comes is not opened.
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
      const oneAtATime = yield* Semaphore.make(1);
      const rowRequestsInTurn = yield* Semaphore.make(1);
      const opening = yield* Semaphore.make(1);
      const keepThenShowInAddress = (open: Option.Option<SessionRef>) =>
        Effect.andThen(
          Option.match(open, { onNone: () => Effect.void, onSome: storage.keepOpen }),
          address.show(open),
        );
      const changeOpen = <A>(
        change: Effect.Effect<A>,
        opened: (result: A) => Option.Option<Option.Option<SessionRef>>,
      ) =>
        opening.withPermit(
          Effect.uninterruptible(
            Effect.tap(change, (result) =>
              Option.match(opened(result), {
                onNone: () => Effect.void,
                onSome: keepThenShowInAddress,
              }),
            ),
          ),
        );

      const benchSettings = yield* SubscriptionRef.make<Option.Option<BenchSettings>>(
        Option.none(),
      );
      const notifying = yield* Ref.make(notNotifying);
      const settingsInTurn = yield* Semaphore.make(1);

      const inFront = yield* SubscriptionRef.make(false);
      yield* shell.windowInFront.pipe(
        Stream.runForEach((told) => SubscriptionRef.set(inFront, told)),
        Effect.catch(() => SubscriptionRef.set(inFront, false)),
        Effect.forkScoped,
      );

      const notificationsWaiting = yield* Queue.sliding<QueuedNotification>(16);
      const showIfStillDue = ({ notification, run }: QueuedNotification) =>
        Effect.flatMap(
          Effect.all([SubscriptionRef.get(inFront), Ref.get(notifying)]),
          ([front, now]) =>
            front || !Option.contains(now.run, run) ? Effect.void : notifier.show(notification),
        );
      yield* Stream.fromQueue(notificationsWaiting).pipe(
        Stream.runForEach(showIfStillDue),
        Effect.forkScoped,
      );
      const notified = yield* Ref.make(noRequestsNotified);

      const applyListUpdate = (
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
              notificationsWaiting,
              asked.map((notification) => ({ notification, run: run.value })),
            );
          }
        });

      const connect = Effect.gen(function* () {
        const hostAddress = yield* shell.hostAddress;
        const client = yield* connectToHost(hostAddress);
        const images = hostImagesOf(hostAddress);
        const { harness, id: hostId } = yield* client.DescribeHost();
        const atStart = [
          ...Option.toArray(yield* address.read),
          ...Option.toArray(yield* storage.openSession(hostId)),
        ];
        const notifyingStops = Ref.update(notifying, (was) => ({ ...was, run: Option.none() }));
        const notifyingThenSwitch = (settings: BenchSettings) =>
          Effect.andThen(
            Ref.update(notifying, (was) => notifyingAfter(was, settings)),
            SubscriptionRef.set(benchSettings, Option.some(settings)),
          );
        yield* client.OpenBenchSettings().pipe(
          Stream.tapError(() => notifyingStops),
          Stream.retry(whileConnectionLost),
          Stream.runForEach(notifyingThenSwitch),
          Effect.ignore({ log: "Warn", message: "DM Bench's own settings cannot be followed" }),
          Effect.forkScoped,
        );
        yield* client.OpenList().pipe(
          Stream.retry(whileConnectionLost),
          Stream.runForEach((update) =>
            applyListUpdate({ client, hostId, images }, harness, atStart, update),
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          SubscriptionRef.set(state, { _tag: "Unreachable", problem: problemOf(error) }),
        ),
      );
      yield* Effect.forkScoped(connect);

      const tellSeen = ({ endedTurn, ref }: Sighting) =>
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
          Option.isSome(sighting) ? tellSeen(sighting.value) : Effect.void,
        ),
        Effect.forkScoped,
      );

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

      const showStarted = (hostId: HostId, row: SessionRow, project?: Project) => {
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
          yield* showStarted(hostId, row, project);
        }),
      );

      const startSession = (projectId: ProjectId) =>
        asked(
          Effect.gen(function* () {
            const { client, hostId } = yield* Deferred.await(connection);
            yield* showStarted(hostId, yield* client.StartSession({ projectId }));
          }),
        );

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

      const openClickedNotification = (tag: string) =>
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
      yield* notifier.clicks.pipe(Stream.runForEach(openClickedNotification), Effect.forkScoped);

      return {
        state,
        inFront,
        benchSettings,
        changeBenchSettings,
        pickFolder,
        startSession,
        rename,
        delete: deleteSession,
        open: (ref) => oneAtATime.withPermit(show(ref)),
        connection: Deferred.await(connection),
      };
    }),
  );
}
