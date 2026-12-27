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
 * connect and after a lost connection. Whether the user sees it now is the Window's to say.
 */
import { Context, Duration, Effect, Layer, Option, Stream } from "effect";

import { text } from "../texts.ts";
import type { HostId, ListUpdate } from "../shapes.ts";
import { folderNameOf, heldProject, heldSession, heldSessionOf, sessionKey } from "./held.ts";
import type { Held, HeldSession, SessionRef } from "./held.ts";
import { Shell } from "./shell.ts";
import type { ShownNotification } from "./shell.ts";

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
    readonly show: (notification: ShownNotification) => Effect.Effect<void>;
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

// What happened to a Session between two of its rows that is worth a notification, in DM
// Bench's own words.
const happened = (
  before: Option.Option<HeldSession>,
  after: HeldSession,
): ReadonlyArray<
  "notification.waitingForUser" | "notification.finished" | "notification.failed"
> => {
  const was = Option.getOrUndefined(before);
  const waits =
    after.openRequest !== null && after.openRequest !== (was?.openRequest ?? null)
      ? (["notification.waitingForUser"] as const)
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
 * The notifications an update of a Host's list asks for, with what was held before it: one
 * for each thing worth one that a changed row shows, and none for a list that arrives whole.
 */
export const notificationsFor = (
  held: Held,
  hostId: HostId,
  update: ListUpdate,
): ReadonlyArray<ShownNotification> => {
  switch (update._tag) {
    case "WholeList":
    case "ProjectAdded":
      return [];
    case "SessionStarted":
    case "SessionRowChanged": {
      const after = heldSessionOf(hostId, update.row);
      const project = heldProject(held, after.project);
      if (Option.isNone(project)) {
        return [];
      }
      const values = { project: folderNameOf(project.value) };
      return happened(heldSession(held, after.ref), after).map((key) => ({
        title: after.title ?? text("frame.untitled"),
        body: text(key, values),
        tag: sessionKey(after.ref),
      }));
    }
  }
};

/** The Session a notification's tag stands for, while the list holds it. */
export const sessionTagged = (held: Held, tag: string): Option.Option<SessionRef> =>
  Option.map(Option.fromUndefinedOr(held.sessions.get(tag)), (session) => session.ref);
