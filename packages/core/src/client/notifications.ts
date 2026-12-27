/**
 * System notifications: what the Client decides to notify, and the one service it notifies
 * through, so that each Client shows a notification its own way: the Window through the
 * Shell's channel, a Remote later as it can.
 *
 * The Client notifies for a change it sees arrive on the list of Projects and Sessions, in
 * two cases: the oldest open Harness Request of a Session becomes one it did not wait on
 * before, so each Harness Request gets one notification; and a Session's newest Turn has a
 * new end, as completed or as failed. It notifies for nothing else: not for a Turn the user
 * stopped, not for a Turn DM Bench's stop cut, and not for a list that arrives whole, as at
 * connect and after a lost connection. Whether the user sees it now is the Window's to say:
 * it asks for none while it is visible and in front.
 */
import { Context, Duration, Effect, Layer, Option, Stream } from "effect";

import { text } from "../texts.ts";
import type { HostId, ListUpdate, SessionItemId } from "../shapes.ts";
import { folderNameOf, heldProject, heldSession, heldSessionOf, sessionKey } from "./held.ts";
import type { Held, HeldSession, SessionRef } from "./held.ts";
import { Shell } from "./shell.ts";
import type { SystemNotification } from "./shell.ts";

/** How long the Client waits for a notification to be taken. */
const showingLimit = Duration.seconds(5);

/**
 * How the Client shows a system notification, and learns which one the user clicked. A
 * notification's tag stands for the Session it is about.
 */
export class Notifier extends Context.Service<
  Notifier,
  {
    /** Shows the notification, or writes to the log why it could not. */
    readonly show: (notification: SystemNotification) => Effect.Effect<void>;
    /** The tag of each notification the user clicked. */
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
      // A Window whose Shell tells no clicks, or tells one that is no tag, takes no click.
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

// Why a Session's new row is worth a notification, in DM Bench's own words, after the row it
// had before: its oldest open Harness Request became one not notified for, or its newest Turn
// has a new end as completed or failed.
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
 * The notifications an update of a Host's list asks for, with what was held before it and
 * the Harness Requests notified for so far: one for each reason a changed row gives, and none
 * for a list that arrives whole. It gives them with the Harness Requests notified for then.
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
