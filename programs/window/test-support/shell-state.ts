import type { SystemNotification } from "@dm-bench/core/client";
import type { Fiber } from "effect";

import type { RunningHost } from "./hosts.ts";

export interface RequestSent {
  readonly name: string;
  readonly id: string;
  /** Its whole payload as sent. */
  readonly asked: string;
}

/**
 * What stands in for the Shell, and what a journey holds back or breaks of what the page and the
 * Host send each other. Each test starts with it as it is here.
 */
export const shell: {
  host: RunningHost | undefined;
  picks: Array<string>;
  pickerBreaks: boolean;
  inFront: boolean;
  /** The page's listeners to whether the Window is in front. */
  following: Set<(inFront: unknown) => void>;
  notifications: Array<SystemNotification>;
  /** The page's listeners to clicks on a notification. */
  clicking: Set<(tag: unknown) => void>;
  /** What the Shell waits on before it answers that it showed a notification. */
  showing: Promise<void>;
  /** Whether the page's browser storage can be neither read nor written. */
  storageBreaks: boolean;
  /** What the folder picker waits on before it answers. */
  picking: Promise<void>;
  pickerAsked: number;
  /** The surfaces that throw while they draw, as the page reads them on each draw. */
  throwing: Array<string>;
  /** Each directive of the page's security policy that refused something, and how. */
  refused: Array<string>;
  /** How many style elements were put into the page, which the policy refuses. */
  styleElements: number;
  /**
   * What of what the Host sends the page waits while the rest arrives: what its streams send
   * (Effect RPC's `Chunk`), the stream of DM Bench's own settings alone, the answers to requests
   * (`Exit`), or both `Chunk` and `Exit`.
   */
  held: "Chunk" | "OpenBenchSettings" | "Exit" | "Both" | undefined;
  /** What the Host sent the page while held, each to be handed on in its order. */
  heldMessages: Array<{
    readonly tag: string | undefined;
    readonly name: string | undefined;
    readonly handOn: () => void;
  }>;
  /** A Session Item, as the Host sends one, that the page gets with a whole Session's own. */
  besideItsItems: object | undefined;
  /** The messages the page sends while they wait for the test, or undefined while none does. */
  messagesOnTheirWay: Array<() => void> | undefined;
  /** The requests the page sent the Host, by name. */
  requests: Array<string>;
  /** The Client Requests the page sent, each with the id it carried and with what it asked. */
  requestIds: Array<RequestSent>;
  /** What each change of DM Bench's own settings the page sent held. */
  benchChanges: Array<object>;
  /** The page's newest WebSocket. */
  socket: WebSocket | undefined;
  /** Whether a WebSocket the page opens is sent to where no Host answers. */
  unreachable: boolean;
  /**
   * What happens to a request the page sends, by its name and for so many times: it is lost on its
   * way, or that and a reply comes which the page cannot read, or its connection closes right
   * after it.
   */
  trouble: { name: string; what: "lost" | "unreadable" | "closesAfter"; times: number } | undefined;
  /**
   * When the page hears that its connection closed: at once, after its next request of that name,
   * or as the journey calls `hearClose`.
   */
  closeHeard: "atOnce" | "byHand" | { readonly after: string };
  /** Has the page hear that its connection closed, once it has while that is held back. */
  heldClose: (() => void) | undefined;
  /** The page's timers of 30 s or more, which run on the journey's own clock. */
  longTimers: Map<number, Fiber.Fiber<void>>;
} = {
  host: undefined,
  picks: [],
  pickerBreaks: false,
  inFront: true,
  following: new Set(),
  notifications: [],
  clicking: new Set(),
  showing: Promise.resolve(),
  storageBreaks: false,
  picking: Promise.resolve(),
  pickerAsked: 0,
  throwing: [],
  refused: [],
  styleElements: 0,
  held: undefined,
  heldMessages: [],
  besideItsItems: undefined,
  messagesOnTheirWay: undefined,
  requests: [],
  requestIds: [],
  benchChanges: [],
  socket: undefined,
  unreachable: false,
  trouble: undefined,
  closeHeard: "atOnce",
  heldClose: undefined,
  longTimers: new Map(),
};
