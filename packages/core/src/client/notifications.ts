import { Context, Duration, Effect, Layer, Option, Stream } from "effect";

import { text } from "../texts.ts";
import type { HostId, ListUpdate, SessionItemId } from "../shapes.ts";
import { folderNameOf, heldProject, heldSession, heldSessionOf, sessionKey } from "./held.ts";
import type { Held, HeldSession, SessionRef } from "./held.ts";
import { Shell } from "./shell.ts";
import type { SystemNotification } from "./shell.ts";

const showingLimit = Duration.seconds(5);

/**
 * How the Client shows a system notification, and learns which one the user clicked, so that
 * each Client shows one its own way. A notification's tag stands for the Session it is about.
 */
export class Notifier extends Context.Service<
  Notifier,
  {
    /** Shows the notification, or writes to the log why it could not. */
    readonly show: (notification: SystemNotification) => Effect.Effect<void>;
    /**
     * The tag of each notification the user clicked. A Shell that tells no clicks, or tells one
     * that is no tag, gives none.
     */
    readonly clicks: Stream.Stream<string>;
  }
>()("dm-bench/core/client/Notifier") {
  /**
   * Through the Shell's channel, which shows the Window and brings it to the front before it
   * tells a click.
   */
  static readonly ofShell = Layer.effect(Notifier)(
    Effect.map(Shell, (shell) => ({
      show: (notification) =>
        shell
          .showNotification(notification)
          .pipe(
            Effect.timeout(showingLimit),
            Effect.ignore({ log: "Warn", message: "The Shell did not show a notification" }),
          ),
      clicks: Stream.ignore(shell.notificationClicks, { log: "Warn" }),
    })),
  );
}

/**
 * The Harness Requests the Client asked for a notification for, each filed under its
 * Session, so that no request asks twice.
 */
export type NotifiedRequests = ReadonlySet<string>;

export const noRequestsNotified: NotifiedRequests = new Set();

const requestKey = (session: HeldSession, request: SessionItemId): string =>
  `${sessionKey(session.ref)}/${request}`;

type Reason = "notification.waitingForUser" | "notification.finished" | "notification.failed";

const reasonsToNotify = (
  before: Option.Option<HeldSession>,
  after: HeldSession,
  notified: NotifiedRequests,
): ReadonlyArray<Reason> => {
  const was = Option.getOrUndefined(before);
  const waits: ReadonlyArray<Reason> =
    after.openRequest !== null &&
    after.openRequest !== (was?.openRequest ?? null) &&
    !notified.has(requestKey(after, after.openRequest))
      ? ["notification.waitingForUser"]
      : [];
  if (after.turnEnd === null || after.turnEnd.turn === was?.turnEnd?.turn) {
    return waits;
  }
  switch (after.turnEnd.reason) {
    case "completed":
      return [...waits, "notification.finished"];
    case "failed":
      return [...waits, "notification.failed"];
    case "interrupted":
    case "hostStopped":
      return waits;
  }
};

/**
 * The notifications an update of a Host's list asks for, with the Harness Requests notified for
 * then: one per Harness Request, none for a list that arrives whole, as at connect and after a
 * lost connection. Whether the user sees the Session now is the Window's to say.
 */
export const notificationsFor = (
  held: Held,
  notified: NotifiedRequests,
  hostId: HostId,
  update: ListUpdate,
): readonly [ReadonlyArray<SystemNotification>, NotifiedRequests] => {
  switch (update._tag) {
    case "WholeList":
    case "ProjectAdded":
    case "ProjectChanged":
    case "SessionGone":
      return [[], notified];
    case "SessionStarted":
    case "SessionRowChanged": {
      const after = heldSessionOf(hostId, update.row);
      const project = heldProject(held, after.project);
      if (Option.isNone(project)) {
        return [[], notified];
      }
      const values = { project: folderNameOf(project.value) };
      const reasons = reasonsToNotify(heldSession(held, after.ref), after, notified);
      return [
        reasons.map((reason) => ({
          title: after.title ?? text("frame.untitled"),
          body: text(reason, values),
          tag: sessionKey(after.ref),
        })),
        reasons.includes("notification.waitingForUser") && after.openRequest !== null
          ? new Set([...notified, requestKey(after, after.openRequest)])
          : notified,
      ];
    }
  }
};

/** The Session a notification's tag stands for, while the list holds it. */
export const sessionTagged = (held: Held, tag: string): Option.Option<SessionRef> =>
  Option.map(Option.fromUndefinedOr(held.sessions.get(tag)), (session) => session.ref);
