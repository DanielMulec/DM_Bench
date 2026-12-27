import { Duration, Option } from "effect";

import type { BenchSettings, TurnId } from "../shapes.ts";
import { heldSession } from "./held.ts";
import type { SessionRef } from "./held.ts";
import type { SystemNotification } from "./shell.ts";
import { sameOpen, seenSession } from "./window-state.ts";
import type { WindowState } from "./window-state.ts";

/**
 * A telling that the user sees a Session: as it shows, with its newest Turn that ended, so that
 * the Host is told again when a Turn ends while the user sees it.
 */
export interface Sighting {
  readonly ref: SessionRef;
  readonly endedTurn: TurnId | null;
}

/** What the user sees now, if anything: the Session the Window shows in front. */
export const sightingNow = (state: WindowState, inFront: boolean): Option.Option<Sighting> =>
  Option.map(seenSession(state, inFront), (ref) => ({
    ref,
    endedTurn:
      state._tag === "Connected"
        ? (Option.getOrUndefined(heldSession(state.held, ref))?.turnEnd?.turn ?? null)
        : null,
  }));

/**
 * Whether notifications are on, as the Window takes it: while they are, the run they are in,
 * a new one each time they turn on; none while they are off, and none while the Host has not
 * reported them since the Window connected or since the connection was lost. The runs that
 * began are counted, so that no run comes twice.
 */
export interface Notifying {
  readonly run: Option.Option<number>;
  readonly runsBegun: number;
}

export const notNotifying: Notifying = { run: Option.none(), runsBegun: 0 };

/**
 * What the Host reported of notifications: a new run when they turn on, the same run while
 * they stay on, and none while they are off.
 */
export const notifyingAfter = (was: Notifying, settings: BenchSettings): Notifying => {
  if (!settings.notifications) {
    return { ...was, run: Option.none() };
  }
  return Option.isSome(was.run)
    ? was
    : { run: Option.some(was.runsBegun + 1), runsBegun: was.runsBegun + 1 };
};

/** A notification asked for, in the run of notifications it was asked for in. */
export interface Asked {
  readonly notification: SystemNotification;
  readonly run: number;
}

export const sameSighting = (a: Option.Option<Sighting>, b: Option.Option<Sighting>): boolean =>
  sameOpen(
    Option.map(a, (sighting) => sighting.ref),
    Option.map(b, (sighting) => sighting.ref),
  ) && Option.getOrUndefined(a)?.endedTurn === Option.getOrUndefined(b)?.endedTurn;

/** How long the Window waits for the Host to take a telling that a Session was seen. */
export const tellingLimit = Duration.seconds(10);
