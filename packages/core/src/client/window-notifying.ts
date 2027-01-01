import { Duration, Option } from "effect";

import type { BenchSettings, TurnId } from "../shapes.ts";
import { heldSession } from "./held.ts";
import type { SessionRef } from "./held.ts";
import type { SystemNotification } from "./shell.ts";
import { sameOpen, seenSession } from "./window-state.ts";
import type { WindowState } from "./window-state.ts";

export interface Sighting {
  readonly ref: SessionRef;
  readonly endedTurn: TurnId | null;
}

export const sightingNow = (state: WindowState, inFront: boolean): Option.Option<Sighting> =>
  Option.map(seenSession(state, inFront), (ref) => ({
    ref,
    endedTurn:
      state._tag === "Connected"
        ? (Option.getOrUndefined(heldSession(state.held, ref))?.turnEnd?.turn ?? null)
        : null,
  }));

export interface Notifying {
  readonly run: Option.Option<number>;
  readonly runsBegun: number;
}

export const notNotifying: Notifying = { run: Option.none(), runsBegun: 0 };

export const notifyingAfter = (was: Notifying, settings: BenchSettings): Notifying => {
  if (!settings.notifications) {
    return { ...was, run: Option.none() };
  }
  return Option.isSome(was.run)
    ? was
    : { run: Option.some(was.runsBegun + 1), runsBegun: was.runsBegun + 1 };
};

export interface QueuedNotification {
  readonly notification: SystemNotification;
  readonly run: number;
}

export const sameSighting = (a: Option.Option<Sighting>, b: Option.Option<Sighting>): boolean =>
  sameOpen(
    Option.map(a, (sighting) => sighting.ref),
    Option.map(b, (sighting) => sighting.ref),
  ) && Option.getOrUndefined(a)?.endedTurn === Option.getOrUndefined(b)?.endedTurn;

export const tellingLimit = Duration.seconds(10);
