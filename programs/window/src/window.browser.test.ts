/**
 * The Window's journeys: the Window's page in real Chromium, connected to a real Host on a
 * throwaway Data Folder, whose Harness plays a recording of the real Harness on a clock the
 * journey moves. The stand-ins are the Shell's channel, and the late arrival of what the Host's
 * streams send where a journey holds it back.
 */
import { connectToHost, shellChannelName } from "@dm-bench/core/client";
import type { HostClient, ShellChannel, SystemNotification } from "@dm-bench/core/client";
import { draftsKeptOf, holdDatabase, imagesKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { Allow, ClientRequestId, SessionId, SessionItemId } from "@dm-bench/core/shapes";
import type { OptionPicks, PermissionMode, SessionItem, Turn } from "@dm-bench/core/shapes";
import { surfacesThrowingName } from "@dm-bench/ui/error-boundary";
import { DateTime, Effect, ManagedRuntime, Option, Redacted, Stream } from "effect";
import type { Fiber } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import type { HostOptions, LeftAtTheHandOver, RunningHost } from "../test-support/hosts.ts";
import type { FileChanges } from "../test-support/repositories.ts";
import { settingsTold, untilDeclared } from "../test-support/declarations.ts";
import { dataCarrying, pngOfSize } from "../test-support/files.ts";
import type { FileHanded } from "../test-support/files.ts";
import { installShellName, windowPagePath } from "../test-support/page-names.ts";
import { restartedHost } from "../test-support/restarted-host.ts";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    startHost: (options?: HostOptions) => Promise<RunningHost>;
    advanceClock: (url: string, millis: number) => Promise<void>;
    stopHost: (url: string) => Promise<void>;
    stopHostMovingClock: (url: string) => Promise<void>;
    endHosts: () => Promise<void>;
    recordedMessage: (recording?: string) => Promise<string>;
    recordedMessages: (recording?: string) => Promise<ReadonlyArray<string>>;
    recordedSettings: (recording?: string) => Promise<{
      readonly permissionMode: PermissionMode;
      readonly plan: boolean;
      readonly picks: OptionPicks;
    }>;
    recordedImages: (
      recording: string,
    ) => Promise<ReadonlyArray<{ readonly type: string; readonly base64: string }>>;
    saveItemOfUnknownKind: (dataFolder: string, sessionId: string) => Promise<void>;
    /**
     * Rewrites what a stopped Host saved into what a crash leaves, `marked` says whether after the
     * message's first mark; what then stands there.
     */
    leaveAsKilledAtTheHandOver: (
      dataFolder: string,
      message: string,
      marked: boolean,
    ) => Promise<LeftAtTheHandOver>;
    readByTheHarness: (url: string, message: string) => Promise<boolean>;
    copyDataFolder: (
      dataFolder: string,
      hostId?: string,
    ) => Promise<{ readonly dataFolder: string; readonly hostId: string }>;
    makeRepository: (files: Readonly<Record<string, string>>, name?: string) => Promise<string>;
    makeFolder: (files: Readonly<Record<string, string>>) => Promise<string>;
    changeRepository: (folder: string, changes: FileChanges) => Promise<void>;
    snapshotsIn: (folder: string) => Promise<number>;
    unmakeRepository: (folder: string) => Promise<void>;
    removeStoredImage: (dataFolder: string, id: string) => Promise<void>;
    removeSnapshots: (folder: string) => Promise<ReadonlyArray<readonly [string, string]>>;
    restoreSnapshots: (
      folder: string,
      refs: ReadonlyArray<readonly [string, string]>,
    ) => Promise<void>;
  }
}

// The recordings with work in their Turn: tool calls that ran, failed and were refused, with
// thinking; and a subagent, with code in its answer.
const toolCalls = "tool-calls";
const subagent = "subagent";
// The recording of a Turn the user stopped while its answer streamed, and a message after it.
const stoppedTurn = "stopped-turn";
const continuedTurn = "continued-turn";
// The recordings of a permission Claude Code asked for: allowed, denied with words, and
// stopped; and of two subagents whose permissions waited at once.
const permissionAllowed = "permission-allowed";
const permissionDenied = "permission-denied";
const permissionStopped = "permission-stopped";
const permissionAllowedForSession = "permission-allowed-for-session";
const permissionNoStandingRule = "permission-no-standing-rule";
const subagentRequests = "subagent-requests";

interface RequestSent {
  readonly name: string;
  readonly id: string;
  /** Its whole payload as sent. */
  readonly asked: string;
}

const shell: {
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

const pageClock = ManagedRuntime.make(TestClock.layer({ warningDelay: "1 hour" }));

const stopLongTimers = () => {
  for (const timer of shell.longTimers.values()) {
    timer.interruptUnsafe();
  }
  shell.longTimers.clear();
};

/** Has the page's waits of 30 s or more run on Effect's test clock, and the shorter ones as ever. */
const putLongTimersOnTheTestClock = (page: Window & typeof globalThis) => {
  const { clearTimeout: clearNative, setTimeout: setNative } = page;
  stopLongTimers();
  let last = 0;
  Reflect.set(page, "setTimeout", (run: () => void, millis = 0) => {
    if (millis < 30_000) {
      return setNative.call(page, run, millis);
    }
    last -= 1;
    const id = last;
    const ran = Effect.sync(() => {
      shell.longTimers.delete(id);
      run();
    });
    shell.longTimers.set(id, pageClock.runFork(Effect.andThen(Effect.sleep(millis), ran)));
    return id;
  });
  Reflect.set(page, "clearTimeout", (id: number | undefined) => {
    const timer = id === undefined ? undefined : shell.longTimers.get(id);
    if (id === undefined || timer === undefined) {
      clearNative.call(page, id);
      return;
    }
    shell.longTimers.delete(id);
    timer.interruptUnsafe();
  });
};

const passTime = (millis: number) => pageClock.runPromise(TestClock.adjust(millis));

/** Hands the page what the Host sent it while held, in its order, and holds no more. */
const letThrough = () => {
  shell.held = undefined;
  for (const { handOn } of shell.heldMessages.splice(0)) {
    handOn();
  }
};

/** As `letThrough`, but the answers to requests still wait. */
const letStreamsThrough = () => {
  shell.held = "Exit";
  const waiting = Map.groupBy(shell.heldMessages, ({ tag }) => tag === "Chunk");
  shell.heldMessages = waiting.get(false) ?? [];
  for (const { handOn } of waiting.get(true) ?? []) {
    handOn();
  }
};

/** Hands the page the answers to its requests of that name, and holds all else as before. */
const letAnswersThrough = (name: string) => {
  const isOne = (held: (typeof shell.heldMessages)[number]) =>
    held.tag === "Exit" && held.name === name;
  const answers = shell.heldMessages.filter(isOne);
  shell.heldMessages = shell.heldMessages.filter((held) => !isOne(held));
  for (const { handOn } of answers) {
    handOn();
  }
};

/** Lets the messages the page sent go to the Host, and holds none any more. */
const letMessagesGo = () => {
  const waiting = shell.messagesOnTheirWay ?? [];
  shell.messagesOnTheirWay = undefined;
  for (const go of waiting) {
    go();
  }
};

const handedOn = new WeakSet<Event>();

const tagOf = (message: unknown): string | undefined =>
  typeof message === "object" &&
  message !== null &&
  "_tag" in message &&
  typeof message._tag === "string"
    ? message._tag
    : undefined;

/** The names of the page's requests by the ids Effect RPC gave them, on its newest connection. */
const namesByRpcId = new Map<unknown, string>();

const requestNameOf = (message: unknown): string | undefined =>
  typeof message === "object" && message !== null && "requestId" in message
    ? namesByRpcId.get(message.requestId)
    : undefined;

const isHeld = (message: unknown): boolean => {
  const tag = tagOf(message);
  switch (shell.held) {
    case "Both":
      return tag === "Chunk" || tag === "Exit";
    case "OpenBenchSettings":
      return tag === "Chunk" && requestNameOf(message) === "OpenBenchSettings";
    default:
      return tag !== undefined && tag === shell.held;
  }
};

const messagesIn = (data: string): ReadonlyArray<unknown> => {
  const parsed: unknown = JSON.parse(data);
  return Array.isArray(parsed) ? parsed : [parsed];
};

const withOneMoreItem = (message: string): string =>
  JSON.stringify(
    JSON.parse(message, (_key, value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      "_tag" in value &&
      value._tag === "WholeSession" &&
      "items" in value &&
      Array.isArray(value.items)
        ? { ...value, items: [...value.items, shell.besideItsItems] }
        : value,
    ),
  );

/** Holds back what of the message is `shell.held`, and hands the rest on at once. */
const holdBack = (socket: WebSocket, event: MessageEvent<unknown>) => {
  const { besideItsItems, held } = shell;
  if (
    (held === undefined && besideItsItems === undefined) ||
    handedOn.has(event) ||
    typeof event.data !== "string"
  ) {
    return;
  }
  const messages = messagesIn(
    besideItsItems === undefined ? event.data : withOneMoreItem(event.data),
  );
  if (besideItsItems === undefined && !messages.some(isHeld)) {
    return;
  }
  event.stopImmediatePropagation();
  for (const message of messages) {
    const handOn = () => {
      const again = new MessageEvent("message", { data: JSON.stringify(message) });
      handedOn.add(again);
      socket.dispatchEvent(again);
    };
    if (isHeld(message)) {
      shell.heldMessages.push({ tag: tagOf(message), name: requestNameOf(message), handOn });
    } else {
      handOn();
    }
  }
};

const holdClose = (socket: WebSocket, event: CloseEvent) => {
  if (shell.closeHeard === "atOnce" || handedOn.has(event)) {
    return;
  }
  event.stopImmediatePropagation();
  shell.heldClose = () => {
    const again = new CloseEvent("close", { code: event.code, reason: event.reason });
    handedOn.add(again);
    socket.dispatchEvent(again);
  };
};

const hearClose = () => {
  const { heldClose } = shell;
  shell.closeHeard = "atOnce";
  shell.heldClose = undefined;
  heldClose?.();
};

// What asks for nothing to change, and the one change of which the Host keeps no Receipt.
const withoutAnId = new Set([
  "DescribeHost",
  "OpenList",
  "OpenSession",
  "OpenSessionSettings",
  "OpenBenchSettings",
  "OpenChangedTurns",
  "ChangesOfTurn",
  "ChangeBenchSettings",
]);

const payloadOf = (message: object): object =>
  "payload" in message && typeof message.payload === "object" && message.payload !== null
    ? message.payload
    : {};

/** The id a Client Request carries, a message's its own; an empty one when it carries none. */
const idCarriedBy = (name: string, payload: object): string => {
  if (name === "SendMessage") {
    return "itemId" in payload ? String(payload.itemId) : "";
  }
  return "requestId" in payload ? String(payload.requestId) : "";
};

const troubleOf = (name: string) => {
  const { trouble } = shell;
  if (trouble?.name !== name || trouble.times === 0) {
    return undefined;
  }
  trouble.times -= 1;
  return trouble.what;
};

const noteName = (name: string, message: object) => {
  if (typeof shell.closeHeard === "object" && name === shell.closeHeard.after) {
    queueMicrotask(hearClose);
  }
  if ("id" in message) {
    namesByRpcId.set(message.id, name);
  }
};

const noteRequests = (sent: string) => {
  let trouble: ReturnType<typeof troubleOf>;
  for (const message of messagesIn(sent)) {
    if (
      typeof message === "object" &&
      message !== null &&
      "_tag" in message &&
      message._tag === "Request" &&
      "tag" in message
    ) {
      const name = String(message.tag);
      shell.requests.push(name);
      trouble ??= troubleOf(name);
      noteName(name, message);
      const payload = payloadOf(message);
      if (name === "ChangeBenchSettings") {
        shell.benchChanges.push(payload);
      }
      if (!withoutAnId.has(name)) {
        shell.requestIds.push({
          name,
          id: idCarriedBy(name, payload),
          asked: JSON.stringify(payload),
        });
      }
    }
  }
  return trouble;
};

/** Gives the page a reply to the request it sent, of a kind Effect RPC does not know. */
const replyUnreadably = (socket: WebSocket, sent: string) => {
  const request = messagesIn(sent).find((message) => tagOf(message) === "Request");
  const requestId =
    typeof request === "object" && request !== null && "id" in request ? request.id : undefined;
  const reply = { _tag: "Exit", requestId, exit: { _tag: "Neither" } };
  socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(reply) }));
};

/**
 * The page's WebSocket, on which what is `shell.held` waits, so that an answer can arrive before
 * an update the Host sent first, or after one it sent later.
 */
const holdingStreams = (Native: typeof WebSocket): typeof WebSocket =>
  class extends Native {
    constructor(...[url, protocols]: ConstructorParameters<typeof WebSocket>) {
      super(shell.unreachable ? new URL("/nowhere", url) : url, protocols);
      shell.socket = this;
      this.addEventListener("message", (event) => holdBack(this, event));
      this.addEventListener("close", (event) => holdClose(this, event));
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      const trouble = typeof data === "string" ? noteRequests(data) : undefined;
      if (trouble === "lost") {
        return;
      }
      if (trouble === "unreadable" && typeof data === "string") {
        replyUnreadably(this, data);
        return;
      }
      if (
        shell.messagesOnTheirWay !== undefined &&
        typeof data === "string" &&
        data.includes('"tag":"SendMessage"')
      ) {
        shell.messagesOnTheirWay.push(() => super.send(data));
        return;
      }
      super.send(data);
      if (trouble === "closesAfter") {
        this.close();
      }
    }
  };

/** Says whether the Window is visible and in front, as the Shell tells the page. */
const setInFront = (inFront: boolean) => {
  shell.inFront = inFront;
  for (const listener of shell.following) {
    listener(inFront);
  }
};

/** As the Shell hands a click on: the Window comes to the front before the page hears of it. */
const clickNotification = (notification: SystemNotification) => {
  setInFront(true);
  for (const listener of shell.clicking) {
    listener(notification.tag);
  }
};

const standIn: ShellChannel = {
  hostAddress: async () => {
    if (shell.host === undefined) {
      throw new Error("No Host is running.");
    }
    return { url: shell.host.url, access: shell.host.access };
  },
  pickFolder: async () => {
    shell.pickerAsked += 1;
    await shell.picking;
    if (shell.pickerBreaks) {
      throw new Error("The picker broke.");
    }
    return shell.picks.shift() ?? null;
  },
  followWindowInFront: (listener) => {
    shell.following.add(listener);
    listener(shell.inFront);
    return () => {
      shell.following.delete(listener);
    };
  },
  showNotification: async (notification) => {
    shell.notifications.push(notification);
    await shell.showing;
  },
  followNotificationClicks: (listener) => {
    shell.clicking.add(listener);
    return () => {
      shell.clicking.delete(listener);
    };
  },
};
// A page that is loaded follows anew; the listeners of the page before it are gone with it.
Reflect.set(globalThis, installShellName, (child: Window) => {
  shell.following.clear();
  shell.clicking.clear();
  Reflect.set(child, shellChannelName, standIn);
  Reflect.set(child, surfacesThrowingName, shell.throwing);
  const page: Window & typeof globalThis = Object.assign(child);
  page.WebSocket = holdingStreams(page.WebSocket);
  putLongTimersOnTheTestClock(page);
  child.document.addEventListener("securitypolicyviolation", (event) => {
    shell.refused.push(`${event.violatedDirective} ${event.disposition}`);
  });
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        shell.styleElements += node.nodeName === "STYLE" ? 1 : 0;
      }
    }
  }).observe(child.document, { childList: true, subtree: true });
  // As a browser whose storage is turned off answers every use of it.
  if (shell.storageBreaks) {
    for (const storage of ["localStorage", "indexedDB"]) {
      Object.defineProperty(child, storage, {
        get: () => {
          throw new DOMException("The storage is turned off.", "SecurityError");
        },
      });
    }
  }
});

const startHost = async (options?: HostOptions) => {
  shell.host = await commands.startHost(options);
  return shell.host;
};

afterEach(async () => {
  const { styleElements } = shell;
  vi.restoreAllMocks();
  shell.styleElements = 0;
  document.body.replaceChildren();
  const refused = shell.refused.splice(0);
  shell.host = undefined;
  shell.picks = [];
  shell.pickerBreaks = false;
  shell.inFront = true;
  shell.following.clear();
  shell.notifications = [];
  shell.clicking.clear();
  shell.showing = Promise.resolve();
  shell.storageBreaks = false;
  shell.held = undefined;
  shell.heldMessages = [];
  shell.besideItsItems = undefined;
  shell.messagesOnTheirWay = undefined;
  namesByRpcId.clear();
  shell.requests = [];
  const requestIds = shell.requestIds.splice(0);
  shell.benchChanges = [];
  shell.socket = undefined;
  shell.unreachable = false;
  shell.trouble = undefined;
  shell.closeHeard = "atOnce";
  shell.heldClose = undefined;
  stopLongTimers();
  // The Window's pages share the browser storage of the journeys' page.
  localStorage.clear();
  shell.picking = Promise.resolve();
  shell.pickerAsked = 0;
  shell.throwing = [];
  await commands.endHosts();
  // The journeys serve the page under the Shell's style policy (#63).
  expect({ refused, styleElements }).toEqual({
    refused: [],
    styleElements: 0,
  });
  expectIdsOfTheirOwn(requestIds);
});

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Each request carries a UUID that no other one carries; one sent again unchanged is the same one. */
const expectIdsOfTheirOwn = (sent: ReadonlyArray<RequestSent>) => {
  const distinct = new Map(sent.map((request) => [`${request.name} ${request.asked}`, request.id]));
  expect(sent.filter(({ id }) => !uuid.test(id))).toEqual([]);
  expect(new Set(distinct.values()).size).toBe(distinct.size);
};

const settingsChangesSent = () =>
  shell.requestIds.filter(({ name }) => name === "ChangeSessionSettings");

const askedWithoutItsId = (request: RequestSent | undefined) =>
  request?.asked.replace(request.id, "");

// A page opened `beside` is a second window of the same Host, which shares its browser storage;
// it follows the Shell in place of the first one until that loads again.
const openWindow = (address = "", height = 600, { beside = false, width = "100%" } = {}) => {
  const frame = document.createElement("iframe");
  const testid = beside ? "window-beside" : "window";
  frame.src = `${windowPagePath}${address}`;
  frame.dataset["testid"] = testid;
  frame.style.width = width;
  frame.style.height = `${height}px`;
  if (beside) {
    document.body.append(frame);
  } else {
    document.body.replaceChildren(frame);
  }
  const window = page.frameLocator(page.getByTestId(testid));
  return {
    window,
    view: () => frame.contentWindow,
    address: () => frame.contentWindow?.location.search ?? "",
    items: () =>
      [...(frame.contentDocument?.querySelectorAll<HTMLElement>("[data-item-id]") ?? [])].map(
        (element) => ({
          id: element.dataset["itemId"],
          side: element.dataset["align"],
          text: element.textContent,
        }),
      ),
    all: (selector: string) => [...(frame.contentDocument?.querySelectorAll(selector) ?? [])],
    /** The text the page shows for the answer, as a reader sees it. */
    shownAnswer: () => {
      const answer = frame.contentDocument?.querySelector<HTMLElement>("[data-kind=AnswerText]");
      return answer === null || answer === undefined ? null : answer.innerText;
    },
    rows: () =>
      [
        ...(frame.contentDocument?.querySelectorAll<HTMLElement>(
          "[data-kind=Thinking], [data-kind=ToolCall], [data-kind=HarnessRequest]",
        ) ?? []),
      ].map((element) => ({
        id: element.dataset["itemId"],
        kind: element.dataset["kind"],
        state: element.dataset["state"],
        subagent: element.dataset["subagent"],
        text: element.innerText,
        visible: element.checkVisibility(),
      })),
    list: () =>
      frame.contentDocument?.querySelector<HTMLElement>(
        `[aria-label="${text("session.items")}"]`,
      ) ?? undefined,
    /** Records the user's messages the page shows from now on, as the page changes. */
    watchBubbles: () => {
      const seen: Array<ReadonlyArray<string>> = [];
      const observer = new MutationObserver(() => {
        const bubbles = [
          ...(frame.contentDocument?.querySelectorAll<HTMLElement>("[data-align=end]") ?? []),
        ].map((bubble) => `${bubble.dataset["state"]} ${bubble.dataset["itemId"]}`);
        if (bubbles.join() !== (seen.at(-1) ?? []).join()) {
          seen.push(bubbles);
        }
      });
      observer.observe(frame.contentDocument?.body ?? document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      return seen;
    },
    /** Records each mark the sidebar shows from now on, as the page changes, by its kind. */
    watchMarks: () => {
      const seen = new Set<string>();
      const observer = new MutationObserver(() => {
        for (const mark of frame.contentDocument?.querySelectorAll<HTMLElement>("[data-mark]") ??
          []) {
          seen.add(mark.dataset["mark"] ?? "");
        }
      });
      observer.observe(frame.contentDocument?.body ?? document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      return seen;
    },
    reload: () =>
      new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
        frame.contentWindow?.location.reload();
      }),
  };
};

// Asks the Host as a Client does, over the same connection code the Window uses.
const askHost = <A, E>(host: RunningHost, ask: (client: HostClient) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(connectToHost({ url: host.url, access: Redacted.make(host.access) }), ask),
    ),
  );

const listOf = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenList().pipe(Stream.runHead));
  return head._tag === "Some" && head.value._tag === "WholeList" ? head.value.projects : [];
};

// Each Project's folder with the ids of its Sessions, the oldest activity first.
const sessionsOf = async (host: RunningHost) =>
  (await listOf(host)).map(({ project, sessions }) => ({
    folder: project.folder,
    sessions: sessions.map((session) => session.id).toReversed(),
  }));

const hostIdOf = async (host: RunningHost) =>
  (await askHost(host, (client) => client.DescribeHost())).id;

const startSessions = (host: RunningHost, folders: ReadonlyArray<string>) =>
  askHost(host, (client) =>
    Effect.forEach(folders, (folder) =>
      Effect.flatMap(client.ProjectForFolder({ folder }), (project) =>
        client.StartSession({ projectId: project.id }),
      ),
    ),
  );

const addressOf = (hostId: string, sessionId: string) =>
  `?${new URLSearchParams({ host: hostId, session: sessionId }).toString()}`;

const app = "/Users/someone/code/app";
const site = "/Users/someone/code/site";

// Picks a folder with the control of the empty state, or, once there is a Project, of the
// sidebar.
const pickFolderIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("frame.pickFolder") }).click();

const openProjectIn = (window: FrameLocator) =>
  window.getByRole("heading", { name: text("frame.openProject") });

const sidebarIn = (window: FrameLocator) =>
  window.getByRole("navigation", { name: text("frame.sidebar") });

const newSessionIn = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.newSessionIn", { project }) });

describe("the Window", () => {
  it("shows the empty state with one offer, picking a folder, when the Host has no Project", async () => {
    await startHost();

    const { window } = openWindow();

    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeVisible();
    expect(window.getByRole("button").all()).toHaveLength(1);
  });

  it("makes the picked folder a Project and opens a new Session in it, with the session view in the main area", async () => {
    const host = await startHost();
    const { address, window } = openWindow();

    shell.picks = [app];
    await pickFolderIn(window);

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect
      .element(window.getByRole("region", { name: text("session.items") }))
      .toHaveTextContent("");
    const [project] = await sessionsOf(host);
    expect(project?.folder).toBe(app);
    expect(project?.sessions).toHaveLength(1);
    expect(address()).toBe(addressOf(await hostIdOf(host), project?.sessions[0] ?? ""));
  });

  it("opens the same Project and a new Session in it when the same folder is picked again", async () => {
    const host = await startHost();
    const { address, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    const first = address();

    shell.picks = [app];
    await pickFolderIn(window);

    await expect.poll(address).not.toBe(first);
    const projects = await sessionsOf(host);
    expect(projects).toHaveLength(1);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
  });

  it("leaves the Window as it is when the picker closes without a folder", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.picks = [];
    await pickFolderIn(window);

    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeEnabled();
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("says why when the Host refuses the picked folder, and stays as it was", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.picks = ["code/app"];
    await pickFolderIn(window);

    await expect.element(window.getByRole("alert")).toHaveTextContent(
      text("problem.hostRefused", {
        detail: "A Project's folder is named by its absolute path.",
      }),
    );
    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeEnabled();
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("says why when the Shell's folder picker fails, and stays as it was", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.pickerBreaks = true;
    await pickFolderIn(window);

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.shellFailed", { detail: "Error: The picker broke." }));
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("starts another Session in the open Project with the Project's control for a new Session, and opens it", async () => {
    const host = await startHost();
    const { address, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    const first = address();

    await newSessionIn(window, "app").click();

    await expect.poll(address).not.toBe(first);
    const projects = await sessionsOf(host);
    expect(projects.map((project) => project.folder)).toEqual([app]);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
  });

  it("sends each Client Request under an id of its own", async () => {
    await startHost();
    const { window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    await messageBoxIn(window).fill(await commands.recordedMessage());
    await userEvent.keyboard("{Enter}");

    const sent = () => shell.requestIds.map(({ name }) => name);
    await expect
      .poll(sent)
      .toEqual(expect.arrayContaining(["ProjectForFolder", "StartSession", "SendMessage"]));
    expectIdsOfTheirOwn(shell.requestIds);
  });

  it("sends the same action, done twice, under two ids", async () => {
    const { window } = await sessionInWindow();
    const before = settingsChangesSent().length;
    const pick = async (mode: PermissionMode) => {
      const asked = settingsChangesSent().length;
      await pickIn(window, permissionModeIn(window), text(`session.permissionMode.${mode}`));
      await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked(mode));
      await expect.poll(() => settingsChangesSent().length).toBe(asked + 1);
    };

    await pick("acceptEdits");
    await pick("askForApproval");
    await pick("acceptEdits");

    const [first, , second] = settingsChangesSent().slice(before);
    expect(first?.id).toMatch(uuid);
    expect(askedWithoutItsId(first)).toContain("acceptEdits");
    expect(askedWithoutItsId(second)).toBe(askedWithoutItsId(first));
    expect(second?.id).not.toBe(first?.id);
  });

  it("says that the Host refused a message, and a change, whose id was used before, and shows no id", async () => {
    const { host, sessionId, view, window } = await sessionInWindow();
    const requestId = ClientRequestId.make(crypto.randomUUID());
    await askHost(host, (client) =>
      client.RenameSession({ requestId, sessionId: sessionId(), title: "Tea notes" }),
    );
    const makesIds = view()?.crypto ?? expect.fail("The page has not loaded.");
    Reflect.defineProperty(makesIds, "randomUUID", { value: () => requestId, configurable: true });

    await sendIn(window, "Hello");

    const alert = window.getByRole("alert");
    await expect.element(alert).toHaveTextContent(text("session.refused.itemIdTaken"));
    await expect.element(alert).not.toHaveTextContent(requestId);
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");

    await pickIn(window, permissionModeIn(window), text("session.permissionMode.acceptEdits"));

    await expect.element(alert).toHaveTextContent(text("problem.requestIdUsed"));
    await expect.element(alert).not.toHaveTextContent(requestId);
    expect(await savedSession(host, sessionId())).toMatchObject({ items: [], turns: [] });
    Reflect.deleteProperty(makesIds, "randomUUID");
    // This page was made to use one id for all it asked, which the check after a journey refuses.
    shell.requestIds.length = 0;
  });

  it("files a Session under its Host: an address naming it under another Host opens this Host's latest", async () => {
    const other = await startHost();
    const otherId = await hostIdOf(other);
    const host = await startHost();
    const [older, latest] = await startSessions(host, [app, site]);

    const { address, window } = openWindow(addressOf(otherId, older?.id ?? ""));

    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(address()).toBe(addressOf(await hostIdOf(host), latest?.id ?? ""));
  });

  it("says that the Host cannot be reached, and why, when the Host refuses the Window's access", async () => {
    const host = await startHost();
    shell.host = { ...host, access: "not-the-windows-access" };

    const { window } = openWindow();

    await expect
      .element(window.getByRole("status"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
  });
});

const messageBoxIn = (window: FrameLocator) =>
  window.getByRole("textbox", { name: text("session.messageBox") });

const pickerIn = (window: FrameLocator, option: string) =>
  window.getByRole("button", {
    name: new RegExp(`^${text("session.option.picked", { option, value: "" })}`, "u"),
  });

const permissionModeIn = (window: FrameLocator) => pickerIn(window, text("session.permissionMode"));

const pickedIn = (option: string, value: string) =>
  text("session.option.picked", { option, value });

const modePicked = (mode: PermissionMode) =>
  pickedIn(text("session.permissionMode"), text(`session.permissionMode.${mode}`));

const pickIn = async (window: FrameLocator, picker: Locator, value: string) => {
  await picker.click();
  await window.getByRole("menuitemradio", { name: value, exact: true }).click();
};

const entriesIn = async (all: (selector: string) => ReadonlyArray<Element>, picker: Locator) => {
  await picker.click();
  await expect.poll(() => all("[role=menuitemradio]").length).toBeGreaterThan(0);
  const entries = all("[role=menuitemradio]").map((entry) => ({
    name: entry.textContent,
    disabled: entry.getAttribute("aria-disabled") === "true",
    description: entry.getAttribute("aria-description"),
  }));
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => all("[role=menuitemradio]").length).toBe(0);
  return entries;
};

const planSwitchIn = (window: FrameLocator) =>
  window.getByRole("switch", { name: text("session.plan") });

// The Markdown of an answer as a reader sees it once drawn, without signs, spaces and the
// targets of links, and without HTML that the cleaner takes out with its content.
const visibleText = (markdown: string) =>
  markdown
    .replaceAll(/<script[\s\S]*?<\/script>/gu, "")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/\]\([^)]*\)?/gu, "")
    .replaceAll(/[\s#*_|[\]`-]/gu, "");

const shownText = (shown: string | null) => (shown === null ? null : visibleText(shown));

const sendIn = async (window: FrameLocator, text: string) => {
  await messageBoxIn(window).fill(text);
  await userEvent.keyboard("{Enter}");
};

const sessionIdIn = (address: string) =>
  SessionId.make(new URLSearchParams(address).get("session") ?? "");

const savedSession = async (host: RunningHost, sessionId: SessionId) => {
  const head = await askHost(host, (client) =>
    client.OpenSession({ sessionId }).pipe(Stream.runHead),
  );
  return head._tag === "Some" && head.value._tag === "WholeSession" ? head.value : undefined;
};

const answerOf = (items: ReadonlyArray<SessionItem>) =>
  items.find((item) => item.content._tag === "AnswerText");

const sessionInWindow = async (options?: HostOptions, height?: number) => {
  const host = await startHost(options);
  const opened = openWindow("", height);
  shell.picks = [app];
  await pickFolderIn(opened.window);
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  const sessionId = () => sessionIdIn(opened.address());
  // With no Harness, or one that is missing, no recording plays.
  if (options?.recording !== null && options?.harnessMissing !== true) {
    await setAsRecorded(host, sessionId(), opened.window, options?.recording);
  }
  return { host, ...opened, sessionId, playUntil: playUntilIn(host, sessionId) };
};

type SavedSession = NonNullable<Awaited<ReturnType<typeof savedSession>>>;

/** Sets a Session to the mode the recording was made in, as another Client sets it, so it plays. */
const setAsRecorded = async (
  host: RunningHost,
  sessionId: SessionId,
  window: FrameLocator,
  recording?: string,
) => {
  const settings = await commands.recordedSettings(recording);
  // A pick is taken once the Harness has said what it can be set to.
  if (Object.keys(settings.picks).length > 0) {
    await untilDeclared(host, sessionId);
  }
  await askHost(host, (client) => client.ChangeSessionSettings({ sessionId, ...settings }));
  await expect
    .element(permissionModeIn(window))
    .toHaveAccessibleName(modePicked(settings.permissionMode));
};

const playUntilIn =
  (host: RunningHost, sessionId: () => SessionId) =>
  async (
    done: (saved: SavedSession) => boolean,
    onStep: (saved: SavedSession) => Promise<void> = async () => {},
  ) => {
    for (;;) {
      const saved = await savedSession(host, sessionId());
      if (saved !== undefined && done(saved)) {
        return saved;
      }
      await commands.advanceClock(host.url, 100);
      const after = await savedSession(host, sessionId());
      if (after !== undefined) {
        await onStep(after);
      }
    }
  };

const settingsOf = async (host: RunningHost, sessionId: SessionId) => {
  const head = await settingsTold(host, sessionId);
  if (head._tag === "None") {
    throw new Error("The Host told nothing of the Session's settings.");
  }
  return head.value;
};

const turnEnded = (saved: { readonly turns: ReadonlyArray<{ readonly end: unknown }> }) =>
  saved.turns.some((turn) => turn.end !== null);

const answersAndKindsIn = ({ items }: { readonly items: ReadonlyArray<SessionItem> }) =>
  items.map(({ content }) => (content._tag === "AnswerText" ? content.text : content._tag));

const answerArriving = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  answerOf(saved.items)?.closing === null;

const answerIn = (window: FrameLocator) =>
  window
    .getByRole("region", { name: text("session.items") })
    .getByRole("heading", { name: "Teas" });

describe("the session view", () => {
  it("shows a sent message at once as a bubble on the right, and the Host's copy takes its place under the same id", async () => {
    const { all, host, items, sessionId, watchBubbles, window } = await sessionInWindow();
    const message = await commands.recordedMessage();
    const bubbles = watchBubbles();

    await sendIn(window, message);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => bubbles.at(-1)?.[0]?.startsWith("saved ")).toBe(true);
    const copy = (await savedSession(host, sessionId()))?.items.find(
      (item) => item.content._tag === "UserMessage",
    );
    expect(copy?.content).toMatchObject({ text: message });
    expect(bubbles).toEqual([[`sending ${copy?.id}`], [`saved ${copy?.id}`]]);
    expect(items()).toEqual([{ id: copy?.id, side: "end", text: message }]);
    const [row] = all("[data-align=end]");
    const [bubble] = all("[data-align=end] [data-slot=message-content] > div");
    const rowBox = row?.getBoundingClientRect();
    const bubbleBox = bubble?.getBoundingClientRect();
    expect(Math.abs((bubbleBox?.right ?? 0) - (rowBox?.right ?? 0))).toBeLessThan(1);
    expect(bubbleBox?.width ?? 0).toBeLessThan((rowBox?.width ?? 0) * 0.9);
  });

  it("draws the answer's text while the recording plays, only as the Host saves it, in the steps of the timer", async () => {
    const { items, playUntil, shownAnswer, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    await expect.poll(() => items().length).toBe(1);

    let savedText: string | undefined;
    const shownSteps: Array<string | null> = [];
    await playUntil(turnEnded, async (saved) => {
      const answer = answerOf(saved.items);
      const text = answer?.content._tag === "AnswerText" ? answer.content.text : undefined;
      if (text === savedText) {
        // Nothing was saved in this step, so the page shows what it showed.
        expect(shownText(shownAnswer())).toBe(shownSteps.at(-1) ?? null);
        return;
      }
      savedText = text;
      const expected = text === undefined ? null : visibleText(text);
      await expect.poll(() => shownText(shownAnswer())).toBe(expected);
      shownSteps.push(expected);
    });

    expect(shownSteps.length).toBeGreaterThanOrEqual(3);
    const region = window.getByRole("region", { name: text("session.items") });
    await expect.element(answerIn(window)).toBeVisible();
    expect(region.getByRole("listitem").all()).toHaveLength(4);
    await expect.element(region.getByRole("table")).toBeVisible();
    expect(region.getByRole("row").all()).toHaveLength(3);
    await expect
      .element(region.getByRole("link", { name: "Example Domain" }))
      .toHaveAttribute("href", "https://example.com");
    await expect.element(region.getByText("kept", { exact: true })).toBeVisible();
  });

  it("cleans HTML in an answer and inserts no raw HTML into the page", async () => {
    const { all, playUntil, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());

    await playUntil(turnEnded);

    await expect.element(answerIn(window)).toBeVisible();
    expect(all("b").map((element) => element.textContent)).toEqual(["kept"]);
    expect(all("script").filter((element) => element.textContent?.includes("alert"))).toEqual([]);
  });

  it("shows the answer so far after a reload in the middle of it, then goes on, with no item twice and none missing", async () => {
    const { items, playUntil, reload, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    const midway = await playUntil(answerArriving);

    await reload();

    await expect.element(answerIn(window)).toBeVisible();
    const region = window.getByRole("region", { name: text("session.items") });
    expect(region.getByRole("link", { name: "Example Domain" }).query()).toBeNull();
    const finished = await playUntil(turnEnded);
    await expect.element(region.getByRole("link", { name: "Example Domain" })).toBeVisible();
    expect(items().map((item) => item.id)).toEqual(finished.items.map((item) => item.id));
    expect(midway.items.map((item) => item.id)).toEqual(finished.items.map((item) => item.id));
  });

  it("shows the message and the answer as they were after the Host was stopped and started again", async () => {
    const { host, items, playUntil, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();
    const before = items();

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const again = openWindow();

    await expect.element(answerIn(again.window)).toBeVisible();
    expect(again.items()).toEqual(before);
  });

  it("names the Harness in the message box as its Harness Adapter names it", async () => {
    const { host, window } = await sessionInWindow();

    const { harness } = await askHost(host, (client) => client.DescribeHost());

    expect(harness?.name.length).toBeGreaterThan(0);
    await expect
      .element(messageBoxIn(window))
      .toHaveAttribute(
        "placeholder",
        text("session.messageBox.placeholder", { harness: harness?.name ?? "" }),
      );
  });

  it("returns a refused message to the message box with the reason when the Host has no Harness", async () => {
    const { items, window } = await sessionInWindow({ recording: null });

    await sendIn(window, "Hello");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.noHarness"));
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
    expect(items()).toEqual([]);
  });

  it("with a Harness that takes no message while a Turn runs, says that Enter queues, queues a message sent meanwhile, and shows it answered once the Turn has ended, on the Harness Conversation of the first Turn", async () => {
    const { all, items, playUntil, window } = await sessionInWindow({
      recording: "second-turn",
      withoutCapabilities: true,
    });
    const [first = "", second = ""] = await commands.recordedMessages("second-turn");
    await sendIn(window, first);
    await expectEnterSays(window, "session.messageBox.waits");

    await sendIn(window, second);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: second }]);
    const finished = await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    // The Harness remembered the code word of the first message.
    await expect.element(regionIn(window).getByText("teapot", { exact: true })).toBeVisible();
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    await expect
      .poll(() => items().map((item) => item.id))
      .toEqual(finished.items.map((item) => item.id));
  });

  it("a second message in a Session is sent and answered, on the Harness Conversation of the first Turn", async () => {
    const { items, playUntil, window } = await sessionInWindow({ recording: "second-turn" });
    const [first = "", second = ""] = await commands.recordedMessages("second-turn");
    await sendIn(window, first);
    await playUntil(allTurnsEnded);
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();

    await sendIn(window, second);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    const finished = await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    // The Harness remembered the code word of the first message.
    await expect.element(regionIn(window).getByText("teapot", { exact: true })).toBeVisible();
    expect(finished.turns[1]?.conversation).toEqual(finished.turns[0]?.conversation);
    await expect
      .poll(() => items().map((item) => item.id))
      .toEqual(finished.items.map((item) => item.id));
  });

  it("shows the Harness's own words beside DM Bench's when a Turn fails, and the message box sends again", async () => {
    const { host, items, playUntil, window } = await sessionInWindow({ recording: "failing-turn" });
    const message = await commands.recordedMessage("failing-turn");
    const harness = await harnessOf(host);
    await sendIn(window, message);

    await playUntil(turnEnded);

    // The Harness was not signed in.
    await expect
      .element(
        regionIn(window).getByText(text("session.notice.notSignedIn", { harness: harness.name })),
      )
      .toBeVisible();
    await expect
      .element(regionIn(window).getByText(harness.signInCommand, { exact: true }))
      .toBeVisible();
    await expect
      .element(regionIn(window).getByText("Not logged in · Please run /login", { exact: true }))
      .toBeVisible();
    await sendIn(window, message);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => items().filter((item) => item.side === "end")).toHaveLength(2);
  });

  it("marks a Turn as cut after DM Bench stopped in the middle of it, with the answer so far", async () => {
    const { host, playUntil, window } = await sessionInWindow();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    await sendIn(window, await commands.recordedMessage());
    await playUntil(answerArriving);

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const again = openWindow();

    await expect.element(regionIn(again.window).getByText(text("session.turn.cut"))).toBeVisible();
    await expect.element(answerIn(again.window)).toBeVisible();
    await messageBoxIn(again.window).fill("And now?");
    await expect.element(sendButtonIn(again.window)).toBeEnabled();
    expect(stopButtonIn(again.window).query()).toBeNull();
  });

  it("shows a cut Turn as cut off, and after it the line of DM Bench's asking where the Turn that goes on begins, in no bubble, with the queue still paused", async () => {
    const { all, host, items, playUntil, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
    await sendIn(window, await commands.recordedMessage(continuedTurn));
    await playUntil(itsCommandRuns);
    await askHost(host, (client) =>
      client.SendMessage({
        sessionId: sessionId(),
        itemId: SessionItemId.make(crypto.randomUUID()),
        text: "And after that?",
        queue: true,
      }),
    );
    await expect.element(window.getByText("And after that?")).toBeVisible();
    const before = await savedSession(host, sessionId());
    expect(before?.queue.messages.map(({ text: queued }) => queued)).toEqual(["And after that?"]);
    expect(before === undefined ? false : itsCommandRuns(before)).toBe(true);

    await commands.stopHostMovingClock(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      recording: continuedTurn,
      clockAt: 60_000,
    });
    const line = regionIn(window).getByText(text("session.continued"));
    await playUntilIn(back, sessionId)((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect.element(line, { timeout: 10_000 }).toBeVisible();
    await expect.element(regionIn(window).getByText("harbour", { exact: true })).toBeVisible();
    await expect.element(regionIn(window).getByText(text("session.turn.cut"))).toBeVisible();
    await expect
      .poll(() =>
        all(
          "[data-kind=UserMessage], [data-turn-end], [data-kind=ContinuationMessage], [data-turn]",
        ).map(
          (each) => each.getAttribute("data-kind") ?? each.getAttribute("data-turn-end") ?? "Turn",
        ),
      )
      .toEqual(["UserMessage", "Turn", "hostStopped", "ContinuationMessage", "Turn"]);
    await expect
      .poll(() => items().map(({ text: shown }) => shown))
      .not.toContain(text("harness.goOn"));
    await expect.poll(() => window.getByText(text("harness.goOn")).query()).toBeNull();
    await expect.element(window.getByText(text("session.queue.paused"))).toBeVisible();
  });

  it("shows Stop beside Send while a Turn runs; Stop ends the Turn, which says the user stopped it with its answer so far, and the next message goes on", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: stoppedTurn });
    const [task = "", next = ""] = await commands.recordedMessages(stoppedTurn);
    expect(stopButtonIn(window).query()).toBeNull();
    await sendIn(window, task);

    await expect.element(stopButtonIn(window)).toBeVisible();
    expect(sendButtonIn(window).query()).toBeNull();
    await messageBoxIn(window).fill(next);
    const buttonNamed = (name: string) =>
      all("button").find((button) => button.getAttribute("aria-label") === name);
    expect(buttonNamed(text("session.stop"))?.parentElement).toBe(
      buttonNamed(text("session.send"))?.parentElement,
    );
    await playUntil(answerArriving);
    await stopButtonIn(window).click();
    const stopped = await playUntil(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect.element(regionIn(window).getByText(/^Here are the numbers/u)).toBeVisible();
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();
    await sendIn(window, next);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    await expect.element(regionIn(window).getByText("yes", { exact: true })).toBeVisible();
  });

  it("keeps a message sent while the Host cannot be reached in the message box, with a note that it was not sent", async () => {
    const { host, items, window } = await sessionInWindow();

    await commands.stopHost(host.url);
    await sendIn(window, "Hello");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
    expect(items()).toEqual([]);
  });

  it("shows the Session as the Host holds it once the lost connection is back, with no item twice and none missing", async () => {
    const { host, items, playUntil, sessionId, shownAnswer, window } = await sessionInWindow();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    await sendIn(window, await commands.recordedMessage());
    await playUntil(answerArriving);

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });

    await expect
      .element(regionIn(window).getByText(text("session.turn.cut")), { timeout: 10_000 })
      .toBeVisible();
    const saved = await savedSession(back, sessionId());
    expect(items().map((item) => item.id)).toEqual(saved?.items.map((item) => item.id));
    expect(new Set(items().map((item) => item.id)).size).toBe(items().length);
    const answer = answerOf(saved?.items ?? []);
    expect(shownText(shownAnswer())).toBe(
      answer?.content._tag === "AnswerText" ? visibleText(answer.content.text) : undefined,
    );
  });
});

const regionIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.items") });

const sendButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.send") });

const stopButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.stop") });

/** The rows of the opened queue, each as its state and the first line it shows. */
const queuedRowsIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-queued]").map((row) => ({
    state: row.getAttribute("data-state"),
    line: row.querySelector("p")?.textContent,
  }));

/** What is docked on the message box, from the top, and the box itself. */
const docksIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  [...(all("[data-queue-dock]")[0]?.parentElement?.children ?? [])].map(
    (part) =>
      ["data-background-dock", "data-todo-dock", "data-queue-dock"].find((dock) =>
        part.hasAttribute(dock),
      ) ?? (part.querySelector("textarea") === null ? "something else" : "the message box"),
  );

const queueIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.queue") });

const messagesSent = () => shell.requestIds.filter(({ name }) => name === "SendMessage");

/** Whether each message the page sent says that the user chose to queue it. */
const choicesToQueueSent = () =>
  messagesSent().map(({ asked }) => {
    const { queue }: { readonly queue?: boolean } = JSON.parse(asked);
    return queue === true;
  });

const expectEnterSays = (
  window: FrameLocator,
  says: `session.messageBox.${"enterSends" | "enterQueues" | "waits"}`,
) => expect.element(messageBoxIn(window)).toHaveAttribute("placeholder", text(says));

const userMessagesIn = (saved: { readonly items: ReadonlyArray<SessionItem> } | undefined) =>
  (saved?.items ?? []).filter((item) => item.content._tag === "UserMessage");

const allTurnsEnded = (saved: { readonly turns: ReadonlyArray<{ readonly end: unknown }> }) =>
  saved.turns.length > 0 && saved.turns.every((turn) => turn.end !== null);

const harnessOf = async (host: RunningHost) => {
  const { harness } = await askHost(host, (client) => client.DescribeHost());
  if (harness === null) {
    throw new Error("The Host has no Harness.");
  }
  return harness;
};
const toolCallIn = (items: ReadonlyArray<SessionItem>, tool: string) =>
  items.find((item) => item.content._tag === "ToolCall" && item.content.tool === tool);

const itsCommandRuns = ({ items, turns }: Pick<SavedSession, "items" | "turns">) =>
  turns.length === 1 && turns[0]?.end === null && toolCallIn(items, "Bash")?.closing === null;

const requestCardIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.request") });

const buttonIn = (window: FrameLocator, name: Parameters<typeof text>[0]) =>
  window.getByRole("button", { name: text(name), exact: true });

/** The answers on a request's card, Stop aside, as they stand from left to right. */
const answersOn = (card: Locator) =>
  card
    .getByRole("button")
    .elements()
    .map((button) => button.textContent)
    .filter((name) => name !== text("session.stop"));

const denyingIn = (window: FrameLocator) => async () => {
  const deny = buttonIn(window, "session.request.deny").query();
  if (deny !== null && !deny.hasAttribute("disabled")) {
    await buttonIn(window, "session.request.deny").click();
  }
};

const turnIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.items") });

const workingLineIn = (window: FrameLocator) =>
  turnIn(window).getByText(
    new RegExp(
      `^(?:${text("session.working")}|${text("session.workingFor", { duration: ".+" })})$`,
      "u",
    ),
  );

const workedDurationOf = (turn: Turn | undefined) => {
  const millis =
    turn?.end === null || turn === undefined
      ? 0
      : DateTime.toEpochMillis(turn.end.at) - DateTime.toEpochMillis(turn.startedAt);
  return text("duration.seconds", { seconds: String(Math.round(millis / 1000)) });
};

const workedLineFor = (saved: { readonly turns: ReadonlyArray<Turn> }) =>
  text("session.workedFor", { duration: workedDurationOf(saved.turns[0]) });

describe("the work of a Turn in the session view", () => {
  it("shows thinking and each tool call as rows while the Turn runs, a tool call with its tool's name and what it was asked", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: toolCalls });
    await sendIn(window, await commands.recordedMessage(toolCalls));
    // The Turn shows that it runs before its Harness has reported anything.
    await expect.element(workingLineIn(window)).toBeVisible();

    const thinking = await playUntil((saved) =>
      saved.items.some((item) => item.content._tag === "Thinking" && item.closing === null),
    );
    await expect
      .poll(() =>
        rows()
          .filter((row) => row.kind === "Thinking" && row.visible)
          .map((row) => row.text),
      )
      .toContain(text("session.thinking"));
    expect(turnEnded(thinking)).toBe(false);

    const withCalls = await playUntil(
      (saved) => toolCallIn(saved.items, "Bash") !== undefined,
      denyingIn(window),
    );

    expect(turnEnded(withCalls)).toBe(false);
    await expect
      .poll(() => rows().filter((row) => row.kind === "ToolCall" && row.visible).length)
      .toBe(3);
    const calls = rows().filter((row) => row.kind === "ToolCall");
    expect(calls.map((row) => row.id)).toEqual(
      ["Write", "Read", "Bash"].map((tool) => toolCallIn(withCalls.items, tool)?.id),
    );
    for (const [index, [tool, asked]] of [
      ["Write", "/scratch/work/notes.txt"],
      ["Read", "/scratch/work/missing.txt"],
      ["Bash", "ls -a"],
    ].entries()) {
      expect(calls[index]?.text).toContain(tool);
      expect(calls[index]?.text).toContain(asked);
    }
    await expect.element(workingLineIn(window)).toBeVisible();
  });

  it("folds a finished Turn's work behind one line that says how long it worked, with the answer below it, and the line opens and closes", async () => {
    const { items, playUntil, rows, window } = await sessionInWindow({ recording: toolCalls });
    await sendIn(window, await commands.recordedMessage(toolCalls));

    const finished = await playUntil(turnEnded, denyingIn(window));

    const line = window.getByRole("button", { name: workedLineFor(finished) });
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rows().length).toBeGreaterThan(3);
    expect(rows().filter((row) => row.visible)).toEqual([]);
    const answer = finished.items.at(-1);
    expect(answer?.content._tag).toBe("AnswerText");
    const shown = items().at(-1);
    expect(shown?.id).toBe(answer?.id);
    await expect
      .element(turnIn(window).getByText(/^Step 1 failed: the Write call was refused/u))
      .toBeVisible();
    expect(workingLineIn(window).query()).toBeNull();

    await line.click();

    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => rows().every((row) => row.visible)).toBe(true);

    await line.click();

    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rows().filter((row) => row.visible)).toEqual([]);
  });

  it("shows a tool's result, a tool call the user denied as refused with what the Harness was told, and a failed tool call as failed", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: toolCalls });
    await sendIn(window, await commands.recordedMessage(toolCalls));
    const finished = await playUntil(turnEnded, denyingIn(window));
    await window.getByRole("button", { name: workedLineFor(finished) }).click();

    const byId = (tool: string) =>
      rows().find((row) => row.id === toolCallIn(finished.items, tool)?.id);
    const refusal = toolCallIn(finished.items, "Write");
    const reason = refusal?.content._tag === "ToolCall" ? refusal.content.result : null;
    expect(reason).toBe("The user pressed Deny, so this tool call did not run.");
    await expect.poll(() => byId("Write")?.visible).toBe(true);
    expect(byId("Write")?.state).toBe("refused");
    expect(byId("Write")?.text).toContain(text("session.tool.refused"));
    expect(byId("Write")?.text).toContain(reason ?? "-");
    expect(byId("Read")?.state).toBe("failed");
    expect(byId("Read")?.text).toContain(text("session.tool.failed"));
    expect(byId("Bash")?.state).toBe("completed");
    expect(byId("Bash")?.text).not.toContain(text("session.tool.failed"));

    await window.getByRole("button", { name: /Bash\s*ls -a/u }).click();

    await expect.poll(() => byId("Bash")?.text).toContain(".\n..");
  });

  it("shows a subagent's rows inside the Turn that started them, marked as the subagent's, while the Turn goes on", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: subagent });
    await sendIn(window, await commands.recordedMessage(subagent));

    const working = await playUntil((saved) =>
      saved.items.some((item) => item.subagent !== null && item.content._tag === "ToolCall"),
    );

    expect(turnEnded(working)).toBe(false);
    const agent = toolCallIn(working.items, "Agent");
    const section = turnIn(window).getByRole("region", {
      name: text("session.subagent", { task: "Count ls -a entries" }),
    });
    await expect.element(section).toBeVisible();
    await expect.element(section).toMatchTextContent(/Bash\s*ls -a/u);
    await expect
      .poll(() =>
        rows()
          .filter((row) => row.subagent !== undefined)
          .map((row) => row.subagent),
      )
      .toEqual([agent?.id]);
    expect(rows().find((row) => row.id === agent?.id)?.subagent).toBeUndefined();

    const finished = await playUntil(turnEnded);
    await window.getByRole("button", { name: workedLineFor(finished) }).click();

    await expect.element(section).toBeVisible();
    expect(
      rows()
        .filter((row) => row.subagent === agent?.id)
        .map((row) => row.id),
    ).toEqual(
      finished.items
        .filter((item) => item.subagent?.id === agent?.id && item.content._tag !== "AnswerText")
        .map((item) => item.id),
    );
    // The subagent's own text is drawn inside its rows too.
    await expect.element(section.getByText("2 entries.")).toBeVisible();
  });
});

describe("the answer in the session view", () => {
  it("colours code in an answer by its language", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: subagent });
    await sendIn(window, await commands.recordedMessage(subagent));

    await playUntil(turnEnded);

    await expect.element(turnIn(window).getByText("const")).toBeVisible();
    const [block] = all("[data-language=typescript]");
    const tokens = [...(block?.querySelectorAll("span span") ?? [])];
    const colourOf = (word: string) => {
      const token = tokens.find((element) => element.textContent?.trim() === word);
      return token === undefined ? undefined : getComputedStyle(token).color;
    };
    const plain = block === undefined ? undefined : getComputedStyle(block).color;
    const colours = ["const", "entries", "2"].map(colourOf);
    expect(colours.every((colour) => colour !== undefined && colour !== plain)).toBe(true);
    expect(new Set(colours).size).toBe(3);
  });

  it("follows the end while text streams, stays in place once the user has scrolled up, and follows again at the end", async () => {
    const { list, playUntil, window } = await sessionInWindow(undefined, 260);
    await sendIn(window, await commands.recordedMessage());
    const scrolls = () => {
      const scroller = list();
      return scroller === undefined ? false : scroller.scrollHeight > scroller.clientHeight;
    };
    const atEnd = () => {
      const scroller = list();
      return scroller === undefined
        ? false
        : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
    };
    const shownHeight = () => list()?.scrollHeight ?? 0;
    const scrollTo = (top: number) => {
      const scroller = list();
      if (scroller !== undefined) {
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event("scroll"));
      }
    };

    let followed = 0;
    await playUntil(
      (saved) => answerArriving(saved) && scrolls() && followed >= 2,
      async () => {
        await expect.poll(atEnd).toBe(true);
        followed += scrolls() ? 1 : 0;
      },
    );

    scrollTo(0);
    const before = shownHeight();
    await playUntil((saved) => shownHeight() > before || turnEnded(saved));

    expect(shownHeight()).toBeGreaterThan(before);
    expect(list()?.scrollTop).toBe(0);

    scrollTo(shownHeight());
    const again = shownHeight();
    await playUntil((saved) => shownHeight() > again || turnEnded(saved));

    expect(shownHeight()).toBeGreaterThan(again);
    await expect.poll(atEnd).toBe(true);
  });

  it("leads back to the end with Latest once the user has scrolled away, and puts the list at its end when the user sends a message, wherever it was", async () => {
    const { list, playUntil, window } = await sessionInWindow({ recording: stoppedTurn }, 300);
    const [task = "", next = ""] = await commands.recordedMessages(stoppedTurn);
    const fromTheEnd = () => fromTheEndOf(list());
    const scrollTo = (top: number) => scrollListTo(list(), top);
    const latest = window.getByRole("button", { name: text("session.latest") });
    await sendIn(window, task);
    await playUntil(answerArriving);
    await stopButtonIn(window).click();
    await playUntil(turnEnded);
    // The answer, one number a line, is taller than the list.
    await expect.poll(() => scrollRangeOf(list())).toBeGreaterThan(300);
    expect(latest.query()).toBeNull();

    scrollTo(0);

    await expect.element(latest).toBeVisible();
    await latest.click();
    await expect.poll(fromTheEnd).toBeLessThan(2);
    await expect.poll(() => latest.query()).toBeNull();

    scrollTo(0);
    await sendIn(window, next);

    await expect.poll(fromTheEnd).toBeLessThan(2);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    await expect.element(regionIn(window).getByText("yes", { exact: true })).toBeVisible();
    await expect.poll(fromTheEnd).toBeLessThan(2);
  });

  it("leaves out a Session Item of a kind it does not know, without an error", async () => {
    const { host, items, playUntil, sessionId, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    const finished = await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();
    const before = items();
    const session = sessionId();

    await commands.stopHost(host.url);
    await commands.saveItemOfUnknownKind(host.dataFolder, session);
    const restarted = await startHost({ dataFolder: host.dataFolder });
    const again = openWindow();

    await expect.element(answerIn(again.window)).toBeVisible();
    expect(again.items()).toEqual(before);
    expect(again.items().map((item) => item.id)).toEqual(finished.items.map((item) => item.id));
    const saved = await savedSession(restarted, session);
    expect(saved?.items.map((item) => item.content._tag)).toContain("OtherKind");
    expect(again.window.getByRole("alert").query()).toBeNull();
  });
});

const fromTheEndOf = (scroller: HTMLElement | undefined) =>
  scroller === undefined ? 0 : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

const scrollRangeOf = (scroller: HTMLElement | undefined) =>
  scroller === undefined ? 0 : scroller.scrollHeight - scroller.clientHeight;

const scrollListTo = (scroller: HTMLElement | undefined, top: number) => {
  if (scroller !== undefined) {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
  }
};

const requestsIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.filter((item) => item.content._tag === "HarnessRequest");

const requestWaiting = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  requestsIn(saved).some((item) => item.closing === null);

describe("a Harness Request in the session view", () => {
  it("takes the place of the message box with the tool and what it was asked; Allow runs the tool, and what the user had typed is in the message box again", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await messageBoxIn(window).fill("The next thing to do");

    await playUntil(requestWaiting);

    const card = requestCardIn(window);
    await expect.element(card).toBeVisible();
    await expect
      .element(
        card.getByRole("heading", { name: text("session.request.permission", { tool: "Write" }) }),
      )
      .toBeVisible();
    await expect.element(card.getByText("/scratch/work/notes.txt", { exact: true })).toBeVisible();
    expect(messageBoxIn(window).query()).toBeNull();
    // Nothing goes on while the request waits.
    const waiting = await playUntil(requestWaiting);
    expect(turnEnded(waiting)).toBe(false);
    const asked = toolCallIn(waiting.items, "Write");
    await expect.poll(() => rows().find((row) => row.id === asked?.id)?.state).toBe("waiting");
    expect(rows().find((row) => row.id === asked?.id)?.text).toContain(
      text("session.tool.waiting"),
    );
    expect(rows().filter((row) => row.kind === "HarnessRequest")).toEqual([]);

    await buttonIn(window, "session.request.allow").click();
    const finished = await playUntil(turnEnded);

    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toHaveValue("The next thing to do");
    const write = toolCallIn(finished.items, "Write");
    expect(write?.closing).toBe("completed");
    await window.getByRole("button", { name: workedLineFor(finished) }).click();
    await expect.poll(() => rows().find((row) => row.id === write?.id)?.state).toBe("completed");
    expect(rows().filter((row) => row.kind === "HarnessRequest")).toEqual([]);
  });

  it("shows Allow, Allow for this Session and Deny on a permission that offers it; Allow for this Session closes the request, and the tool call says it was allowed for the Session", async () => {
    const { playUntil, rows, window } = await sessionInWindow({
      recording: permissionAllowedForSession,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowedForSession));
    await playUntil(requestWaiting);

    await expect
      .poll(() => answersOn(requestCardIn(window)))
      .toEqual([
        text("session.request.allow"),
        text("session.request.allowForSession"),
        text("session.request.deny"),
      ]);

    await buttonIn(window, "session.request.allowForSession").click();
    const finished = await playUntil(turnEnded);

    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    const bash = toolCallIn(finished.items, "Bash");
    expect(bash?.closing).toBe("completed");
    await window.getByRole("button", { name: workedLineFor(finished) }).click();
    await expect.poll(() => rows().find((row) => row.id === bash?.id)?.state).toBe("completed");
    await expect
      .poll(() => rows().find((row) => row.id === bash?.id)?.text)
      .toContain(text("session.tool.allowedForSession"));
  });

  it("shows Allow and Deny alone on a permission for which the Harness allows no standing rule", async () => {
    const { playUntil, window } = await sessionInWindow({ recording: permissionNoStandingRule });
    await sendIn(window, await commands.recordedMessage(permissionNoStandingRule));
    await playUntil(requestWaiting);

    await expect
      .poll(() => answersOn(requestCardIn(window)))
      .toEqual([text("session.request.allow"), text("session.request.deny")]);
  });

  it("Deny with words refuses the tool call, which shows what the Harness was told, and the Turn goes on", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: permissionDenied });
    await sendIn(window, await commands.recordedMessage(permissionDenied));
    await playUntil(requestWaiting);
    const card = requestCardIn(window);
    await expect
      .element(
        card.getByText(
          text("session.request.blockedPath", { path: "/scratch/dm-bench-made-here" }),
        ),
      )
      .toBeVisible();

    await card
      .getByRole("textbox", { name: text("session.request.words") })
      .fill("Leave the folders as they are.");
    await buttonIn(window, "session.request.deny").click();
    const finished = await playUntil(turnEnded);

    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await window.getByRole("button", { name: workedLineFor(finished) }).click();
    const bash = toolCallIn(finished.items, "Bash");
    await expect.poll(() => rows().find((row) => row.id === bash?.id)?.state).toBe("refused");
    expect(rows().find((row) => row.id === bash?.id)?.text).toContain(
      "The user pressed Deny, so this tool call did not run. Their words: Leave the folders as they are.",
    );
  });

  it("Stop on the request ends the Turn, which says the user stopped it, and the request's tool call shows that it never finished, in one row", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: permissionStopped });
    await sendIn(window, await commands.recordedMessage(permissionStopped));
    await playUntil(requestWaiting);

    await requestCardIn(window)
      .getByRole("button", { name: text("session.stop") })
      .click();
    const stopped = await playUntil(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await window.getByRole("button", { name: workedLineFor(stopped) }).click();
    const request = requestsIn(stopped)[0]?.content;
    const asked =
      request?._tag === "HarnessRequest" && request.request._tag === "Permission"
        ? request.request.toolCall
        : undefined;
    await expect.poll(() => rows().find((row) => row.id === asked)?.visible).toBe(true);
    expect(rows().find((row) => row.id === asked)).toMatchObject({ state: "unfinished" });
    expect(rows().find((row) => row.id === asked)?.text).toContain(text("session.tool.unfinished"));
    expect(rows().filter((row) => row.kind === "HarnessRequest")).toEqual([]);
  });

  it("puts the list at its end when a request opens while the user reads further up, and leaves it where the user reads once the last request has closed", async () => {
    const { list, playUntil, window } = await sessionInWindow(
      { recording: permissionAllowed },
      280,
    );
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    // The user scrolls up while the Turn still runs, long before the request opens: once the
    // message is saved, and while the Host's clock stands still, the list is taller than it
    // shows and stands at its end.
    const beforeRequest = await playUntil(
      (saved) =>
        saved.items.some((item) => item.content._tag === "UserMessage") || requestWaiting(saved),
    );
    expect(requestWaiting(beforeRequest)).toBe(false);
    await expect.poll(() => scrollRangeOf(list())).toBeGreaterThan(20);
    await expect.poll(() => fromTheEndOf(list())).toBeLessThan(2);
    expect(requestCardIn(window).query()).toBeNull();
    scrollListTo(list(), 0);
    expect(fromTheEndOf(list())).toBeGreaterThan(20);

    await playUntil(requestWaiting);

    await expect.element(requestCardIn(window)).toBeVisible();
    await expect.poll(() => fromTheEndOf(list())).toBeLessThan(2);
    scrollListTo(list(), 0);
    await buttonIn(window, "session.request.allow").click();
    await playUntil(turnEnded);
    await expect.element(messageBoxIn(window)).toBeVisible();
    expect(fromTheEndOf(list())).toBeGreaterThan(20);
    expect(list()?.scrollTop).toBe(0);
  });

  it("shows the request again after a reload, and the answer given after the reload reaches the waiting Turn", async () => {
    const { playUntil, reload, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();

    await reload();

    await expect.element(requestCardIn(window)).toBeVisible();
    await buttonIn(window, "session.request.allow").click();
    const finished = await playUntil(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(toolCallIn(finished.items, "Write")?.closing).toBe("completed");
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
  });

  it("marks a subagent's request with the subagent, and of two that wait at once shows the older first and the other once it is answered", async () => {
    const { playUntil, window } = await sessionInWindow({ recording: subagentRequests });
    await sendIn(window, await commands.recordedMessage(subagentRequests));
    const both = await playUntil(
      (saved) => requestsIn(saved).filter((item) => item.closing === null).length === 2,
    );
    const [older, newer] = requestsIn(both);
    const card = requestCardIn(window);

    await expect.element(card).toHaveAttribute("data-request", older?.id ?? "");
    await expect.element(card).toHaveAttribute("data-subagent", older?.subagent?.id ?? "");
    await expect
      .element(card.getByText(text("session.subagent", { task: "Write a.txt file" })))
      .toBeVisible();
    await expect.element(card.getByText("/scratch/work/a.txt", { exact: true })).toBeVisible();
    await expect
      .element(card.getByText(text("session.request.position", { position: "1", count: "2" })))
      .toBeVisible();

    await buttonIn(window, "session.request.allow").click();

    await expect.element(requestCardIn(window)).toHaveAttribute("data-request", newer?.id ?? "");
    expect(
      requestCardIn(window)
        .getByText(text("session.request.position", { position: "1", count: "2" }))
        .query(),
    ).toBeNull();
    await expect
      .element(
        requestCardIn(window).getByText(text("session.subagent", { task: "Write b.txt file" })),
      )
      .toBeVisible();
    await buttonIn(window, "session.request.allow").click();
    const finished = await playUntil(turnEnded);
    expect(requestsIn(finished).map((item) => item.closing)).toEqual(["completed", "completed"]);
  });

  it("says why an answer was not given when the Host cannot be reached, and keeps the request", async () => {
    const { host, playUntil, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();

    await commands.stopHost(host.url);
    await buttonIn(window, "session.request.allow").click();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notAnswered.unreachable"));
    await expect.element(requestCardIn(window)).toBeVisible();
    await expect.element(buttonIn(window, "session.request.allow")).toBeEnabled();
  });
});

// The recordings of a question with three questions under Full access, answered; of plans
// approved under "Accept edits" and under Full access; of a plan sent back to keep planning,
// and stopped when it came again.
const questionAnswered = "question-answered";
const planApprovedAcceptEdits = "plan-approved-accept-edits";
const planApprovedFullAccess = "plan-approved-full-access";
const planKeptPlanning = "plan-kept-planning";

const optionIn = (window: FrameLocator, label: string, kind: "radio" | "checkbox") =>
  requestCardIn(window).getByRole(kind, { name: label });

const ownAnswerIn = (window: FrameLocator, question: string) =>
  requestCardIn(window).getByRole("textbox", {
    name: text("session.request.ownAnswer", { question }),
  });

const decisionIn = (window: FrameLocator, name: string) =>
  regionIn(window).getByRole("region", { name });

const openRequestIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  requestsIn(saved).find((item) => item.closing === null);

/** A Session in the Window whose Host stopped and started again while its Turn waited on a question. */
const questionLeftOpen = async () => {
  const opened = await sessionInWindow({ recording: questionAnswered });
  const { host, playUntil, window } = opened;
  await sendIn(window, await commands.recordedMessage(questionAnswered));
  await playUntil(requestWaiting);
  const again = await restartedHost(host, startHost, questionAnswered);
  await expect.element(regionIn(window).getByText(text("session.turn.cut"))).toBeVisible();
  await expect.element(requestCardIn(window)).toBeVisible();
  return { ...opened, again };
};

describe("questions and plan approvals in the session view", () => {
  it("shows one question at a time with its number, options and descriptions; Next goes on once it has an answer, Send on the last sends one for each, and the question stays with its answers", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: questionAnswered });
    await sendIn(window, await commands.recordedMessage(questionAnswered));
    await messageBoxIn(window).fill("The next thing to do");

    await playUntil(requestWaiting);

    const card = requestCardIn(window);
    const questionIn = (question: string) =>
      card.getByRole("group", { name: question, exact: false });
    const numbered = (number: string) =>
      card.getByText(text("session.request.questionNumber", { number, count: "3" }));
    await expect.element(card).toBeVisible();
    expect(messageBoxIn(window).query()).toBeNull();
    await expect.element(numbered("1")).toBeVisible();
    await expect.element(questionIn("Which drink would you like?")).toBeVisible();
    await expect.element(card.getByText("A cup of tea")).toBeVisible();
    expect(questionIn("Which snacks would you like?").query()).toBeNull();
    expect(buttonIn(window, "session.request.previous").query()).toBeNull();
    expect(buttonIn(window, "session.request.sendAnswers").query()).toBeNull();
    const next = buttonIn(window, "session.request.next");
    const marked = () => all("[data-slot=choice][data-invalid]").length;
    await next.click();
    await expect.element(numbered("1")).toBeVisible();
    await expect.poll(marked).toBe(2);
    // Nothing goes on while the request waits, also under Full access.
    expect(turnEnded(await playUntil(requestWaiting))).toBe(false);

    await optionIn(window, "Coffee", "radio").click();
    expect(marked()).toBe(0);
    await optionIn(window, "Tea", "radio").click();
    await next.click();
    await expect.element(numbered("2")).toBeVisible();
    await expect.element(card.getByText("A slice of cake")).toBeVisible();
    await expect.element(optionIn(window, "Biscuits", "checkbox")).toBeVisible();
    await optionIn(window, "Biscuits", "checkbox").click();
    await optionIn(window, "Fruit", "checkbox").click();
    await optionIn(window, "Cake", "checkbox").click();
    await optionIn(window, "Fruit", "checkbox").click();
    await next.click();

    await expect.element(numbered("3")).toBeVisible();
    const send = buttonIn(window, "session.request.sendAnswers");
    await optionIn(window, "Mug", "radio").click();
    await ownAnswerIn(window, "Which cup would you like?").fill("A tall glass");
    await expect.element(optionIn(window, "Mug", "radio")).not.toBeChecked();
    // Previous goes back with the answers given kept; words of whitespace alone are no answer.
    await buttonIn(window, "session.request.previous").click();
    await expect.element(optionIn(window, "Cake", "checkbox")).toBeChecked();
    await buttonIn(window, "session.request.previous").click();
    await expect.element(optionIn(window, "Tea", "radio")).toBeChecked();
    await ownAnswerIn(window, "Which drink would you like?").fill("   ");
    await next.click();
    await expect.element(numbered("1")).toBeVisible();
    await expect.poll(marked).toBe(2);
    await optionIn(window, "Tea", "radio").click();
    await next.click();
    await next.click();
    await expect
      .element(ownAnswerIn(window, "Which cup would you like?"))
      .toHaveValue("A tall glass");
    await send.click();
    const finished = await playUntil(turnEnded);

    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toHaveValue("The next thing to do");
    await expect
      .element(
        regionIn(window).getByText(
          "You'd like tea with biscuits and cake, served in a tall glass.",
        ),
      )
      .toBeVisible();
    const decision = decisionIn(
      window,
      text("session.request.questions", { headers: "Drink, Snacks, Cup" }),
    );
    await expect.element(decision).toBeVisible();
    await expect
      .element(
        decision.getByText("Which snacks would you like? You can pick more than one.", {
          exact: false,
        }),
      )
      .toBeVisible();
    await expect
      .poll(() =>
        all("[data-chosen]")
          .filter((chosen) => chosen.closest("[data-kind=HarnessRequest]") !== null)
          .map((chosen) => chosen.textContent?.replace(text("session.request.picked"), "")),
      )
      .toEqual(["Tea", "Biscuits", "Cake", "A tall glass"]);
    await expect.element(decision.getByText("Coffee", { exact: true })).toBeVisible();
  });

  it("an answer the Harness did not confirm stays on its question, with a line below it that says so and Stop for the Turn, also once the Turn was stopped and after a reload", async () => {
    const { host, playUntil, reload, sessionId, window } = await sessionInWindow({
      recording: questionAnswered,
      takesNoAnswer: true,
    });
    await sendIn(window, await commands.recordedMessage(questionAnswered));
    await playUntil(requestWaiting);
    await optionIn(window, "Tea", "radio").click();
    await buttonIn(window, "session.request.next").click();
    await optionIn(window, "Biscuits", "checkbox").click();
    await buttonIn(window, "session.request.next").click();
    await ownAnswerIn(window, "Which cup would you like?").fill("A tall glass");
    await buttonIn(window, "session.request.sendAnswers").click();

    const decision = decisionIn(
      window,
      text("session.request.questions", { headers: "Drink, Snacks, Cup" }),
    );
    const answerAndLineStand = async (
      line: "session.answerUnconfirmed" | "session.answerUnconfirmed.turnRuns",
    ) => {
      const unconfirmed = regionIn(window).getByText(text(line), { exact: true });
      await expect.element(unconfirmed).toBeVisible();
      await expect.element(decision.getByText("A tall glass", { exact: true })).toBeVisible();
      await expect
        .poll(
          () =>
            unconfirmed.element().getBoundingClientRect().top -
            decision.element().getBoundingClientRect().bottom,
        )
        .toBeGreaterThanOrEqual(0);
    };
    await answerAndLineStand("session.answerUnconfirmed.turnRuns");
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    const running = await savedSession(host, sessionId());
    expect(running?.turns[0]?.end).toBeNull();

    await buttonIn(window, "session.stop").click();
    const stopped = await playUntil(turnEnded);
    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await answerAndLineStand("session.answerUnconfirmed");

    await reload();
    await answerAndLineStand("session.answerUnconfirmed");
  });

  it("the final answer of a Turn stays in sight below its work when the Session says only after it that an answer was not confirmed, also after a reload", async () => {
    const { playUntil, reload, window } = await sessionInWindow({
      recording: questionAnswered,
      confirmsNoAnswer: true,
    });
    await sendIn(window, await commands.recordedMessage(questionAnswered));
    await playUntil(requestWaiting);
    await optionIn(window, "Tea", "radio").click();
    await buttonIn(window, "session.request.next").click();
    await optionIn(window, "Biscuits", "checkbox").click();
    await optionIn(window, "Cake", "checkbox").click();
    await buttonIn(window, "session.request.next").click();
    await ownAnswerIn(window, "Which cup would you like?").fill("A tall glass");
    await buttonIn(window, "session.request.sendAnswers").click();
    const finalAnswer = "You'd like tea with biscuits and cake, served in a tall glass.";
    const finished = await playUntil(
      (whole) =>
        turnEnded(whole) &&
        [finalAnswer, "AnswerUnconfirmed"].every((kind) => answersAndKindsIn(whole).includes(kind)),
    );
    const kinds = answersAndKindsIn(finished);
    expect(kinds.indexOf("AnswerUnconfirmed")).toBeGreaterThan(kinds.indexOf(finalAnswer));

    const workIsFoldedAndTheAnswerStands = async () => {
      await expect
        .element(window.getByRole("button", { name: workedLineFor(finished) }))
        .toHaveAttribute("aria-expanded", "false");
      await expect
        .element(regionIn(window).getByText(text("session.answerUnconfirmed"), { exact: true }))
        .toBeVisible();
      await expect.element(regionIn(window).getByText(finalAnswer, { exact: true })).toBeVisible();
    };
    await workIsFoldedAndTheAnswerStands();
    await reload();
    await workIsFoldedAndTheAnswerStands();
  });

  it("Stop on a question ends the Turn, which says the user stopped it, and the question shows as no longer answerable", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: questionAnswered });
    await sendIn(window, await commands.recordedMessage(questionAnswered));
    await playUntil(requestWaiting);

    await requestCardIn(window)
      .getByRole("button", { name: text("session.stop") })
      .click();
    const stopped = await playUntil(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await window.getByRole("button", { name: workedLineFor(stopped) }).click();
    const request = requestsIn(stopped)[0];
    await expect.poll(() => rows().find((row) => row.id === request?.id)?.visible).toBe(true);
    expect(rows().find((row) => row.id === request?.id)?.text).toContain(
      text("session.request.unanswerable"),
    );
  });

  it("shows a question again after a reload, and the answers given after the reload reach the waiting Turn", async () => {
    const { playUntil, reload, window } = await sessionInWindow({ recording: questionAnswered });
    await sendIn(window, await commands.recordedMessage(questionAnswered));
    await playUntil(requestWaiting);
    await optionIn(window, "Coffee", "radio").click();

    await reload();

    await expect.element(requestCardIn(window)).toBeVisible();
    await optionIn(window, "Tea", "radio").click();
    await buttonIn(window, "session.request.next").click();
    await optionIn(window, "Biscuits", "checkbox").click();
    await optionIn(window, "Cake", "checkbox").click();
    await buttonIn(window, "session.request.next").click();
    await ownAnswerIn(window, "Which cup would you like?").fill("A tall glass");
    await buttonIn(window, "session.request.sendAnswers").click();
    const finished = await playUntil(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
  });

  it("shows a question a restart of the Host left open under its cut Turn, and once it is answered the question with its answers and DM Bench's message as the user's", async () => {
    const { again, sessionId, window } = await questionLeftOpen();
    await expect.poll(() => messageBoxIn(window).query()).toBeNull();
    await expect
      .poll(() => regionIn(window).getByText(text("session.request.cancelled")).query())
      .toBeNull();
    await optionIn(window, "Tea", "radio").click();
    await buttonIn(window, "session.request.next").click();
    await optionIn(window, "Biscuits", "checkbox").click();
    await optionIn(window, "Cake", "checkbox").click();
    await buttonIn(window, "session.request.next").click();
    await ownAnswerIn(window, "Which cup would you like?").fill("A tall glass");
    await buttonIn(window, "session.request.sendAnswers").click();

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    const decision = decisionIn(
      window,
      text("session.request.questions", { headers: "Drink, Snacks, Cup" }),
    );
    await expect.element(decision.getByText("A tall glass")).toBeVisible();
    const saved = await savedSession(again, sessionId());
    const [asked, sent] = userMessagesIn(saved);
    expect(saved?.turns[0]?.id).toBe(asked?.turnId);
    expect(saved?.turns[0]?.end?.reason).toBe("hostStopped");
    expect(sent?.turnId).not.toBe(asked?.turnId);
    await expect
      .poll(() => bubbleOf(sent?.id)?.textContent)
      .toContain(
        text("session.lateAnswer.pair", {
          question: "Which cup would you like?",
          answer: "A tall glass",
        }),
      );
    await expect
      .poll(() => decision.query()?.closest("[data-turn]")?.getAttribute("data-turn"))
      .toBe(asked?.turnId);
    await expect
      .poll(() => {
        const bubble = bubbleOf(sent?.id);
        const row = decision.query();
        return bubble === undefined || row === null
          ? undefined
          : row.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING;
      })
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("Stop on a question a restart of the Host left open closes it and gives the message box back", async () => {
    const { again, rows, sessionId, window } = await questionLeftOpen();
    await expect.poll(() => messageBoxIn(window).query()).toBeNull();

    await stopButtonIn(window).click();

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    const saved = await savedSession(again, sessionId());
    expect(saved?.turns.map(({ end }) => end?.reason)).toEqual(["hostStopped"]);
    const request = saved === undefined ? undefined : requestsIn(saved)[0];
    await regionIn(window)
      .getByRole("button", { name: saved === undefined ? "" : workedLineFor(saved) })
      .click();
    await expect
      .poll(() => rows().find((row) => row.id === request?.id)?.text)
      .toContain(text("session.request.cancelled"));
    expect(userMessagesIn(saved)).toHaveLength(1);
  });

  it("shows a plan drawn as Markdown; Approve lets the Turn go on, the Plan switch turns off without a reload, and the plan stays with the answer", async () => {
    const { playUntil, window } = await sessionInWindow({ recording: planApprovedAcceptEdits });
    await expect.element(planSwitchIn(window)).toBeChecked();
    await sendIn(window, await commands.recordedMessage(planApprovedAcceptEdits));

    await playUntil(requestWaiting);

    const card = requestCardIn(window);
    await expect
      .element(card.getByRole("heading", { name: text("session.request.approvePlan") }))
      .toBeVisible();
    await expect.element(card.getByRole("heading", { name: "Steps" })).toBeVisible();
    await expect.element(card.getByText("/scratch/work/notes.txt", { exact: true })).toBeVisible();
    expect(card.element().textContent).not.toContain("## Steps");

    await buttonIn(window, "session.request.approve").click();

    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    await expect.element(planSwitchIn(window)).not.toBeChecked();
    const finished = await playUntil(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(toolCallIn(finished.items, "Write")?.closing).toBe("completed");
    const decision = decisionIn(window, text("session.request.plan"));
    await expect.element(decision).toBeVisible();
    await expect.element(decision.getByRole("heading", { name: "Steps" })).toBeVisible();
    await expect.element(decision.getByText(text("session.request.approved"))).toBeVisible();
    await expect.element(planSwitchIn(window)).not.toBeChecked();
  });

  it("Keep planning with words sends them back, and the plan comes again with Plan still on; Stop on the plan ends the Turn, and the plan sent back stays with the answer", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: planKeptPlanning });
    await sendIn(window, await commands.recordedMessage(planKeptPlanning));
    const first = openRequestIn(await playUntil(requestWaiting));
    const words = "Call the file hello.txt instead.";

    await requestCardIn(window)
      .getByRole("textbox", { name: text("session.request.planWords") })
      .fill(words);
    await buttonIn(window, "session.request.keepPlanning").click();
    const again = await playUntil((saved) => {
      const open = openRequestIn(saved);
      return open !== undefined && open.id !== first?.id;
    });

    const second = openRequestIn(again);
    await expect.element(requestCardIn(window)).toHaveAttribute("data-request", second?.id ?? "");
    await expect
      .element(requestCardIn(window).getByText("/scratch/work/hello.txt", { exact: true }))
      .toBeVisible();
    await requestCardIn(window)
      .getByRole("button", { name: text("session.stop") })
      .click();
    const stopped = await playUntil(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect.element(planSwitchIn(window)).toBeChecked();
    const decision = decisionIn(window, text("session.request.plan"));
    await expect
      .element(decision.getByText(text("session.request.keptPlanningWith", { words })))
      .toBeVisible();
    await window.getByRole("button", { name: workedLineFor(stopped) }).click();
    await expect
      .poll(() => rows().find((row) => row.id === second?.id)?.text)
      .toContain(text("session.request.unanswerable"));
  });

  it("shows a plan again after a reload under Full access, and Approve given after the reload reaches the waiting Turn", async () => {
    const { playUntil, reload, window } = await sessionInWindow({
      recording: planApprovedFullAccess,
    });
    await sendIn(window, await commands.recordedMessage(planApprovedFullAccess));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();
    // Under Full access too, the plan waits for the user.
    expect(turnEnded(await playUntil(requestWaiting))).toBe(false);

    await reload();

    await expect.element(requestCardIn(window)).toBeVisible();
    await buttonIn(window, "session.request.approve").click();
    const finished = await playUntil(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await expect.element(planSwitchIn(window)).not.toBeChecked();
  });
});

// The recordings of a usage limit, written by hand, and of a Harness Conversation that is
// gone before the second message, with a further message after it.
const usageLimit = "usage-limit";
const conversationGone = "conversation-gone";
// When the recording's usage limit resets: 27 December 2026 at 06:00 UTC, which is 3:00 PM in
// the time zone the journeys run in, Asia/Tokyo.
const resetsAt = Date.UTC(2026, 11, 27, 6);
const hour = 60 * 60 * 1000;

const noticesIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-stop-reason]").map((notice) => ({
    stop: notice.getAttribute("data-stop-reason"),
    texts: [...notice.querySelectorAll("p, pre")].map((part) => part.textContent),
  }));

describe("the notices of a Turn that a known reason stopped", () => {
  it("says that the Harness is missing and shows the install command, with no words in the place of the Harness's", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      harnessMissing: true,
    });
    const harness = await harnessOf(host);
    await sendIn(window, "Hello");

    const saved = await playUntil(turnEnded);

    expect(saved.turns[0]?.end?.message).toBeNull();
    await expect
      .poll(() => noticesIn(all))
      .toEqual([
        {
          stop: "HarnessMissing",
          texts: [
            text("session.notice.harnessMissing", { harness: harness.name }),
            harness.installCommand,
          ],
        },
      ]);
    expect(regionIn(window).getByText(text("session.turn.failedWithoutWords")).query()).toBeNull();
    const shown = noticesIn(all);
    const hostId = await hostIdOf(host);
    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder, harnessMissing: true });
    const again = openWindow(addressOf(hostId, sessionId()));
    await expect.poll(() => noticesIn(again.all)).toEqual(shown);
  });

  it("says when a usage limit resets, as a date and a time of day in the Window's time zone, and sends nothing once that time has passed", async () => {
    const { all, host, items, playUntil, sessionId, window } = await sessionInWindow({
      recording: usageLimit,
      clockAt: resetsAt - hour,
    });
    const harness = await harnessOf(host);
    await sendIn(window, await commands.recordedMessage(usageLimit));

    await playUntil(turnEnded);

    await expect
      .poll(() => noticesIn(all))
      .toEqual([
        {
          stop: "UsageLimit",
          texts: [
            text("session.notice.usageLimit", {
              harness: harness.name,
              resetsAt: "December 27, 2026 at 3:00 PM",
            }),
            "You've hit your limit · resets 3pm (Asia/Tokyo)",
          ],
        },
      ]);
    await commands.advanceClock(host.url, 2 * hour);
    const later = await savedSession(host, sessionId());
    expect(later?.turns).toHaveLength(1);
    expect(userMessagesIn(later)).toHaveLength(1);
    expect(items().filter((item) => item.side === "end")).toHaveLength(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
  });

  it("says that the Harness Conversation is gone and names the setting; a further message says the same, and the button starts and opens a new Session in the same Project, while the old one stays readable", async () => {
    const { address, all, host, playUntil, window } = await sessionInWindow({
      recording: conversationGone,
    });
    const harness = await harnessOf(host);
    const [first = "", second = "", further = ""] =
      await commands.recordedMessages(conversationGone);
    await sendIn(window, first);
    await playUntil(allTurnsEnded);
    // The conversation's file went away once the idle time had ended Claude Code's process.
    await commands.advanceClock(host.url, 35 * 60 * 1000);
    await sendIn(window, second);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    const notice = {
      stop: "ConversationGone",
      texts: [
        text("session.notice.conversationGone", {
          harness: harness.name,
          setting: harness.conversationRetentionSetting,
        }),
        expect.stringMatching(/^No conversation found with session ID: /u),
      ],
    };
    await expect.poll(() => noticesIn(all)).toEqual([notice]);
    await sendIn(window, further);
    const old = await playUntil((saved) => saved.turns.length === 3 && allTurnsEnded(saved));
    await expect.poll(() => noticesIn(all)).toEqual([notice, notice]);
    const oldAddress = address();

    await window
      .getByRole("button", { name: text("session.notice.newSession") })
      .first()
      .click();

    await expect.poll(address).not.toBe(oldAddress);
    const projects = await sessionsOf(host);
    expect(projects.map((project) => project.folder)).toEqual([app]);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
    await expect.element(messageBoxIn(window)).toBeVisible();
    expect(noticesIn(all)).toEqual([]);
    const reopened = openWindow(oldAddress);
    await expect.element(regionIn(reopened.window).getByText("ok", { exact: true })).toBeVisible();
    await expect.poll(() => noticesIn(reopened.all)).toEqual([notice, notice]);
    expect(reopened.items().map((item) => item.id)).toEqual(old.items.map((item) => item.id));
  });
});

const permissionModes = ["askForApproval", "acceptEdits", "approveForMe", "fullAccess"] as const;

const settingsOfSession = async (host: RunningHost, sessionId: SessionId) => {
  const head = await settingsTold(host, sessionId);
  return head._tag === "Some" ? head.value.settings : undefined;
};

const nextMessageLine = (mode: PermissionMode) =>
  text("session.permissionMode.nextMessage", { mode: text(`session.permissionMode.${mode}`) });

describe("the Permission Mode and Plan in the message box", () => {
  it("shows the picker with the four Permission Modes under their names and the Plan switch; a new Session is on Full access with Plan off", async () => {
    await startHost();
    const { all, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);

    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    await expect.element(planSwitchIn(window)).not.toBeChecked();
    await expect.element(permissionModeIn(window)).toBeEnabled();
    await expect.element(planSwitchIn(window)).toBeEnabled();
    expect((await entriesIn(all, permissionModeIn(window))).map(({ name }) => name)).toEqual(
      permissionModes.map((mode) => text(`session.permissionMode.${mode}`)),
    );
  });

  it("draws neither the picker nor the switch when the Host has no Harness, which declares nothing", async () => {
    const { all, window } = await sessionInWindow({ recording: null });

    // What the Session is set to has arrived, with nothing declared.
    await expect.poll(() => all("[data-session-settings]").length).toBe(1);
    expect(permissionModeIn(window).query()).toBeNull();
    expect(planSwitchIn(window).query()).toBeNull();
  });

  it("saves a pick with its Session, for that Session only, and shows it after a reload and after the Host was stopped and started again", async () => {
    const host = await startHost();
    const { address, reload, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    const picked = sessionIdIn(address());

    await pickIn(window, permissionModeIn(window), text("session.permissionMode.acceptEdits"));
    await planSwitchIn(window).click();
    await expect.element(planSwitchIn(window)).toBeChecked();
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("acceptEdits"));
    await reload();
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("acceptEdits"));
    await expect.element(planSwitchIn(window)).toBeChecked();

    await newSessionIn(window, "app").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(picked);
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    await expect.element(planSwitchIn(window)).not.toBeChecked();

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder, port: host.port, access: host.access });
    const again = openWindow(addressOf(await hostIdOf(host), picked));
    await expect
      .element(permissionModeIn(again.window))
      .toHaveAccessibleName(modePicked("acceptEdits"));
    await expect.element(planSwitchIn(again.window)).toBeChecked();
  });

  it("opens the picker and the switch while a Turn runs and takes a pick; a Permission Mode picked then says above the message box that it applies from the next message, until it is picked back or the Turn ends", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect
      .poll(async () => (await savedSession(host, sessionId()))?.turns.map((turn) => turn.end))
      .toEqual([null]);
    const lines = () => all("[data-next-message-mode]").map((shown) => shown.textContent);
    const lineBeforeTheBox = () =>
      (all("[data-next-message-mode]")[0]?.compareDocumentPosition(
        all("textarea")[0] ?? document.body,
      ) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING;

    await expect.element(planSwitchIn(window)).toBeEnabled();
    await planSwitchIn(window).click();
    await expect.element(planSwitchIn(window)).toBeChecked();
    await expect.poll(async () => (await settingsOfSession(host, sessionId()))?.plan).toBe(true);
    await expect.poll(lines).toEqual([]);
    await expect.element(permissionModeIn(window)).toBeEnabled();
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.acceptEdits"));
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("acceptEdits"));
    await expect.poll(lines).toEqual([nextMessageLine("acceptEdits")]);
    await expect
      .poll(async () => (await settingsOfSession(host, sessionId()))?.permissionMode)
      .toBe("acceptEdits");
    await expect.poll(lineBeforeTheBox).toBeTruthy();
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.askForApproval"));
    await expect.poll(lines).toEqual([]);
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.fullAccess"));
    await expect.poll(lines).toEqual([nextMessageLine("fullAccess")]);

    const saved = await playUntil(turnEnded);
    await expect.poll(lines).toEqual([]);
    expect(saved.turns[0]?.end?.reason).toBe("completed");
    expect(saved.turns[0]?.permissionMode).toBe("askForApproval");
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
  });

  it("shows a change of what the Session is set to without a reload, also one another Client made", async () => {
    const { host, sessionId, window } = await sessionInWindow();

    await askHost(host, (client) =>
      client.ChangeSessionSettings({
        sessionId: sessionId(),
        permissionMode: "approveForMe",
        plan: true,
      }),
    );

    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("approveForMe"));
    await expect.element(planSwitchIn(window)).toBeChecked();
  });

  it("says why a pick was not saved when the Host cannot be reached, and keeps what the Session is set to", async () => {
    const { host, window } = await sessionInWindow();

    await commands.stopHost(host.url);
    await planSwitchIn(window).click();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notChanged.unreachable"));
    await expect.element(planSwitchIn(window)).not.toBeChecked();
  });
});

// The recording of a Turn on a Model the user picked, with Claude Code's start-up answer.
const pickedModel = "picked-model";

const modelIn = (window: FrameLocator) => pickerIn(window, text("session.model"));

const thinkingLevelIn = (window: FrameLocator) => pickerIn(window, text("session.thinkingLevel"));

const modelPicked = (value: string) => pickedIn(text("session.model"), value);
const levelPicked = (value: string) => pickedIn(text("session.thinkingLevel"), value);

const offeredIn = async (all: (selector: string) => ReadonlyArray<Element>, picker: Locator) =>
  (await entriesIn(all, picker)).map(({ name }) => name);

const declaredNames = (
  told: Awaited<ReturnType<typeof settingsOf>>,
  option: "model" | "thinkingLevel",
) => told.declared.options.find(({ id }) => id === option)?.values.map(({ name }) => name) ?? [];

const levelWords: Readonly<Record<string, string>> = {
  low: text("session.thinkingLevel.low"),
  medium: text("session.thinkingLevel.medium"),
  high: text("session.thinkingLevel.high"),
  xhigh: text("session.thinkingLevel.xhigh"),
  max: text("session.thinkingLevel.max"),
};

// The names the thinking level's menu shows for the levels the Host declares: the interface's
// own words for a level Harnesses share, else the Harness's name.
const shownLevels = (told: Awaited<ReturnType<typeof settingsOf>>) =>
  told.declared.options
    .find(({ id }) => id === "thinkingLevel")
    ?.values.map(({ id, name }) => levelWords[id] ?? name) ?? [];

const nameOf = (
  told: Awaited<ReturnType<typeof settingsOf>>,
  option: "model" | "thinkingLevel",
  value: string,
) =>
  told.declared.options.find(({ id }) => id === option)?.values.find(({ id }) => id === value)
    ?.name ?? "";

describe("the Model and the thinking level in the message box", () => {
  it("draws no picker until the Harness has said what it has, then one for the Model and one for the thinking level, each with Default first and then what the Harness declares, in its order and under its names", async () => {
    const host = await startHost({ recording: pickedModel });
    const { address, all, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    // The Session opened without waiting for the Harness's answer.
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    expect(modelIn(window).query()).toBeNull();
    expect(thinkingLevelIn(window).query()).toBeNull();

    const told = await untilDeclared(host, sessionIdIn(address()));

    const onDefault = text("session.option.default");
    await expect.element(modelIn(window)).toHaveAccessibleName(modelPicked(onDefault));
    await expect.element(thinkingLevelIn(window)).toHaveAccessibleName(levelPicked(onDefault));
    await expect
      .element(modelIn(window))
      .toHaveTextContent(text("session.option.defaultOf", { option: text("session.model") }));
    expect(await offeredIn(all, modelIn(window))).toEqual([
      onDefault,
      ...declaredNames(told, "model"),
    ]);
    expect(await offeredIn(all, thinkingLevelIn(window))).toEqual([
      onDefault,
      ...shownLevels(told),
    ]);
    // The levels show capitalised, as the Harness names them in lower case.
    expect(await offeredIn(all, thinkingLevelIn(window))).toContain("High");
    expect(declaredNames(told, "thinkingLevel")).toContain("high");
    expect(declaredNames(told, "model").length).toBeGreaterThan(1);
  });

  it('offers the thinking levels of the picked Model, and greys out "Approve for me" for a Model that cannot run it', async () => {
    const host = await startHost({ recording: pickedModel });
    const { address, all, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(permissionModeIn(window)).toBeVisible();
    const sessionId = sessionIdIn(address());
    const told = await untilDeclared(host, sessionId);
    const highest = shownLevels(told).at(-1) ?? "";
    // The recording's Model has no thinking levels and does not report that it can run
    // "Approve for me".
    const { picks } = await commands.recordedSettings(pickedModel);
    const withoutLevels = picks["model"] ?? "";
    const withoutLevelsName = nameOf(told, "model", withoutLevels);
    const approveForMe = async () =>
      (await entriesIn(all, permissionModeIn(window))).find(
        ({ name }) => name === text("session.permissionMode.approveForMe"),
      );

    await pickIn(window, thinkingLevelIn(window), highest);
    await expect.element(thinkingLevelIn(window)).toHaveAccessibleName(levelPicked(highest));
    expect((await approveForMe())?.disabled).toBe(false);
    await pickIn(window, modelIn(window), withoutLevelsName);

    await expect.element(modelIn(window)).toHaveAccessibleName(modelPicked(withoutLevelsName));
    await expect.poll(() => thinkingLevelIn(window).query()).toBeNull();
    expect(await approveForMe()).toMatchObject({
      disabled: true,
      description: text("session.permissionMode.unsupported"),
    });
    expect((await settingsOfSession(host, sessionId))?.picks).toEqual({ model: withoutLevels });

    await pickIn(window, modelIn(window), text("session.option.default"));
    await expect
      .element(thinkingLevelIn(window))
      .toHaveAccessibleName(levelPicked(text("session.option.default")));
    expect((await approveForMe())?.disabled).toBe(false);
    expect(await offeredIn(all, thinkingLevelIn(window))).toHaveLength(
      shownLevels(told).length + 1,
    );
    expect((await settingsOfSession(host, sessionId))?.picks).toEqual({});
  });

  it("saves a pick with its Session and shows it after a reload and after the Host was stopped and started again", async () => {
    const host = await startHost({ recording: pickedModel });
    const { address, reload, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(permissionModeIn(window)).toBeVisible();
    const sessionId = sessionIdIn(address());
    const told = await untilDeclared(host, sessionId);
    const picked = told.declared.options.find(({ id }) => id === "model")?.values.at(-1);
    const pickedName = picked?.name ?? "";

    await pickIn(window, modelIn(window), pickedName);
    await expect.element(modelIn(window)).toHaveAccessibleName(modelPicked(pickedName));
    await expect.element(modelIn(window)).toHaveTextContent(pickedName);
    expect((await settingsOfSession(host, sessionId))?.picks).toEqual({ model: picked?.id });
    await reload();
    await expect.element(modelIn(window)).toHaveAccessibleName(modelPicked(pickedName));

    await commands.stopHost(host.url);
    const again = await startHost({
      recording: pickedModel,
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const reopened = openWindow(addressOf(await hostIdOf(again), sessionId));
    await untilDeclared(again, sessionId);
    await expect.element(modelIn(reopened.window)).toHaveAccessibleName(modelPicked(pickedName));
  });

  it("opens the pickers while a Turn runs and takes a pick, and the running Turn runs on the Model it started with", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: pickedModel,
    });
    const { picks } = await commands.recordedSettings(pickedModel);
    const told = await settingsOf(host, sessionId());
    await expect
      .element(modelIn(window))
      .toHaveAccessibleName(modelPicked(nameOf(told, "model", picks["model"] ?? "")));
    await sendIn(window, await commands.recordedMessage(pickedModel));
    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect
      .poll(async () => (await savedSession(host, sessionId()))?.turns.map((turn) => turn.end))
      .toEqual([null]);

    await expect.element(modelIn(window)).toBeEnabled();
    await pickIn(window, modelIn(window), nameOf(told, "model", "sonnet"));
    await expect
      .element(modelIn(window))
      .toHaveAccessibleName(modelPicked(nameOf(told, "model", "sonnet")));
    await expect.element(thinkingLevelIn(window)).toBeEnabled();
    await pickIn(window, thinkingLevelIn(window), text("session.thinkingLevel.low"));
    await expect
      .element(thinkingLevelIn(window))
      .toHaveAccessibleName(levelPicked(text("session.thinkingLevel.low")));
    await expect
      .poll(async () => (await settingsOfSession(host, sessionId()))?.picks)
      .toEqual({ model: "sonnet", thinkingLevel: "low" });
    await expect.poll(() => all("[data-next-message-mode]").length).toBe(0);
    const saved = await playUntil(turnEnded);

    expect(saved.turns[0]?.end?.reason).toBe("completed");
    expect(saved.turns[0]?.usage?.models).toContain(picks["model"]);
  });

  it("draws no picker when the Harness is missing, and the Session opens and a sent message ends its Turn as before", async () => {
    const { all, host, playUntil, window } = await sessionInWindow({ harnessMissing: true });
    await commands.advanceClock(host.url, 1000);

    await sendIn(window, "Hello");
    const saved = await playUntil(turnEnded);

    expect(saved.turns[0]?.end?.stopReason?._tag).toBe("HarnessMissing");
    await expect.poll(() => noticesIn(all).map(({ stop }) => stop)).toEqual(["HarnessMissing"]);
    expect(all("[data-session-settings]")).toHaveLength(1);
    expect(modelIn(window).query()).toBeNull();
    expect(thinkingLevelIn(window).query()).toBeNull();
  });
});

// The recordings of a message sent into a running Turn: taken at Claude Code's next step, never
// taken because the user stopped the Turn first.
const messageIntoTurn = "message-into-turn";
const messageNotTaken = "message-not-taken";

const toolRunning = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.some((item) => item.content._tag === "ToolCall" && item.closing === null);

const bubbleOf = (id: string | undefined) =>
  document
    .querySelector<HTMLIFrameElement>("[data-testid=window]")
    ?.contentDocument?.querySelector<HTMLElement>(`[data-align=end][data-item-id="${id ?? ""}"]`) ??
  undefined;

/** How a message's bubble is drawn, but for its id and its text. */
const drawnBubble = ({ id }: SessionItem) =>
  bubbleOf(id)
    ?.outerHTML.replace(id, "its id")
    .replace(bubbleOf(id)?.textContent ?? "", "its text");

const turnStateAround = (id: string | undefined) =>
  bubbleOf(id)?.closest("[data-turn]")?.getAttribute("data-state");

const fullAccessWrite = "full-access-write";

/** Once the page has drawn twice more, so that what it was told by then shows. */
const afterTwoFrames = (page: Window | null) =>
  new Promise<void>((drawn) => {
    page?.requestAnimationFrame(() => page.requestAnimationFrame(() => drawn()));
  });

const turnRunsAtItsToolCall = (saved: SavedSession) =>
  saved.turns.some((turn) => turn.end === null) &&
  saved.items.some((item) => item.content._tag === "ToolCall");

/**
 * A Session whose Turn runs on Full access at its tool call, with the Window set to Ask for
 * approval and "one more" in the box, ready to be sent.
 */
const turnInAnotherModeThanTheBox = async () => {
  const opened = await sessionInWindow({ recording: fullAccessWrite });
  const [first = ""] = await commands.recordedMessages(fullAccessWrite);
  await sendIn(opened.window, first);
  await opened.playUntil(turnRunsAtItsToolCall);
  await pickIn(
    opened.window,
    permissionModeIn(opened.window),
    text("session.permissionMode.askForApproval"),
  );
  await messageBoxIn(opened.window).fill("one more");
  await expect
    .element(permissionModeIn(opened.window))
    .toHaveAccessibleName(modePicked("askForApproval"));
  await expect.element(sendButtonIn(opened.window)).toBeEnabled();
  return opened;
};

describe("a message sent into a running Turn", () => {
  it("sends while a Turn runs and shows the message at once as a bubble where it was sent; one Turn answers both, and once it folds its work the bubble stays in sight", async () => {
    const { all, host, playUntil, rows, sessionId, window } = await sessionInWindow({
      recording: messageIntoTurn,
    });
    const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
    await sendIn(window, first);
    const running = await playUntil(toolRunning);
    const tool = running.items.find((item) => item.content._tag === "ToolCall");
    await expect.poll(() => rows().find((row) => row.id === tool?.id)?.visible).toBe(true);
    await expectEnterSays(window, "session.messageBox.enterSends");
    await messageBoxIn(window).fill(second);
    await expect.element(sendButtonIn(window)).toBeEnabled();

    await sendIn(window, second);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(regionIn(window).getByText(second, { exact: true })).toBeVisible();
    const saved = userMessagesIn(await savedSession(host, sessionId()));
    expect(saved).toHaveLength(2);
    const sentInto = saved[1];
    expect(sentInto?.turnId).toBe(running.turns[0]?.id);
    await expect.poll(() => bubbleOf(sentInto?.id)?.dataset["state"]).toBe("saved");
    const toolRow = all(`[data-item-id="${tool?.id ?? ""}"]`)[0];
    expect(turnStateAround(sentInto?.id)).toBe("running");
    expect(
      (toolRow?.compareDocumentPosition(bubbleOf(sentInto?.id) ?? document.body) ?? 0) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const finished = await playUntil(allTurnsEnded);

    expect(finished.turns).toHaveLength(1);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(userMessagesIn(finished).map((item) => item.closing)).toEqual([
      "completed",
      "completed",
    ]);
    await expect
      .element(window.getByRole("button", { name: workedLineFor(finished) }))
      .toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rows().filter((row) => row.visible)).toEqual([]);
    expect(bubbleOf(sentInto?.id)?.checkVisibility()).toBe(true);
    expect(turnStateAround(sentInto?.id)).toBe("ended");
    await expect.element(regionIn(window).getByText(/^first\s+second$/u)).toBeVisible();
  });

  it("refuses a message sent into the Turn after another Permission Mode was picked, says why above the message box and keeps it in the box; once the mode is picked back, it is sent into the Turn", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: messageIntoTurn,
    });
    const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
    await sendIn(window, first);
    const running = await playUntil(toolRunning);
    expect(userMessagesIn(running)).toHaveLength(1);
    expect(running.turns.map((turn) => turn.end)).toEqual([null]);
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.askForApproval"));
    await expect.element(window.getByText(nextMessageLine("askForApproval"))).toBeVisible();
    await expect
      .poll(async () => (await settingsOfSession(host, sessionId()))?.permissionMode)
      .toBe("askForApproval");
    await messageBoxIn(window).fill(second);
    await expect.element(sendButtonIn(window)).toBeEnabled();

    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));
    await expect.element(messageBoxIn(window)).toHaveValue(second);
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(1);

    await pickIn(window, permissionModeIn(window), text("session.permissionMode.fullAccess"));
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect
      .poll(async () => (await settingsOfSession(host, sessionId()))?.permissionMode)
      .toBe("fullAccess");
    await expect.poll(() => all("[data-next-message-mode]").length).toBe(0);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await userEvent.click(messageBoxIn(window));
    await userEvent.keyboard("{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    const finished = await playUntil(allTurnsEnded);
    const saved = userMessagesIn(finished);
    expect(saved).toHaveLength(2);
    expect(saved[1]?.turnId).toBe(finished.turns[0]?.id);
    expect(finished.turns).toHaveLength(1);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
  });

  it("takes back why a message sent into the Turn in another Permission Mode was not sent once that Turn has ended, and keeps the message in the box", async () => {
    const { playUntil, window } = await turnInAnotherModeThanTheBox();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));

    const finished = await playUntil(allTurnsEnded);

    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue("one more");
    expect(userMessagesIn(finished)).toHaveLength(1);
  });

  it("takes back why a message sent into the Turn in another Permission Mode was not sent once another Client sets the Session to the Turn's mode again, while the Turn runs on", async () => {
    const { host, sessionId, window } = await turnInAnotherModeThanTheBox();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));

    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "fullAccess" }),
    );

    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    expect((await savedSession(host, sessionId()))?.turns[0]?.end).toBeNull();
    await expect.element(messageBoxIn(window)).toHaveValue("one more");
  });

  it("keeps why a message sent into the Turn was not sent when the other Permission Mode it was refused for reaches the Window after the refusal, until the Session is on the Turn's mode again", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: fullAccessWrite,
    });
    const [first = ""] = await commands.recordedMessages(fullAccessWrite);
    await sendIn(window, first);
    await playUntil(turnRunsAtItsToolCall);
    shell.held = "Chunk";
    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "askForApproval" }),
    );
    await messageBoxIn(window).fill("one more");
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    await expect.element(sendButtonIn(window)).toBeEnabled();

    await userEvent.keyboard("{Enter}");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));
    letThrough();
    await expect
      .element(permissionModeIn(window))
      .toHaveAccessibleName(modePicked("askForApproval"));
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));
    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "fullAccess" }),
    );

    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    expect((await savedSession(host, sessionId()))?.turns[0]?.end).toBeNull();
  });

  it("says nothing of a message refused for the Turn's other Permission Mode when another Client set the Session to the Turn's mode again before the refusal reached the Window", async () => {
    const { host, sessionId, view, window } = await turnInAnotherModeThanTheBox();
    shell.held = "Exit";
    await userEvent.keyboard("{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => shell.heldMessages.length).toBeGreaterThan(0);
    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "fullAccess" }),
    );
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));

    letThrough();

    await expect.element(messageBoxIn(window)).toHaveValue("one more");
    await afterTwoFrames(view());
    expect(window.getByRole("alert").query()).toBeNull();
    const saved = await savedSession(host, sessionId());
    expect(userMessagesIn(saved)).toHaveLength(1);
    expect(saved?.turns[0]?.end).toBeNull();
  });

  it("shows a message sent into the Turn in the queue where a Harness Request that the Window does not show yet had it queued, above the request's card, and no bubble of it", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: permissionAllowed,
    });
    const [first = ""] = await commands.recordedMessages(permissionAllowed);
    await sendIn(window, first);
    await playUntil((saved) => saved.turns.some((turn) => turn.end === null));
    await expect.element(stopButtonIn(window)).toBeVisible();
    shell.held = "Chunk";
    const waiting = await playUntil((saved) =>
      saved.items.some((item) => item.content._tag === "HarnessRequest" && item.closing === null),
    );
    const request = waiting.items.find((item) => item.content._tag === "HarnessRequest");
    await expect.poll(() => shell.heldMessages.length).toBeGreaterThan(0);
    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
    await expectEnterSays(window, "session.messageBox.enterSends");

    await messageBoxIn(window).fill("one more");
    await userEvent.keyboard("{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect
      .poll(async () => (await savedSession(host, sessionId()))?.queue.messages.length)
      .toBe(1);
    expect(choicesToQueueSent()).toEqual([false, false]);
    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
    letThrough();
    await expect.element(requestCardIn(window)).toBeVisible();
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "one more" }]);
    expect(regionIn(window).getByText("one more", { exact: true }).query()).toBeNull();
    await askHost(host, (client) =>
      client.AnswerRequest({
        sessionId: sessionId(),
        itemId: request?.id ?? SessionItemId.make(""),
        answer: new Allow({}),
      }),
    );

    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "one more" }]);
  });

  it("shows a Slash Command in the queue, and no bubble of it, where another Client started a Turn after the Window last heard", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: "second-turn",
    });
    const [first = "", second = ""] = await commands.recordedMessages("second-turn");
    await sendIn(window, first);
    await playUntil(allTurnsEnded);
    await expect.element(stopButtonIn(window)).not.toBeInTheDocument();
    shell.held = "Chunk";
    await askHost(host, (client) =>
      client.SendMessage({
        sessionId: sessionId(),
        itemId: SessionItemId.make(crypto.randomUUID()),
        text: second,
      }),
    );
    await expect
      .poll(async () => (await savedSession(host, sessionId()))?.turns.at(-1)?.end)
      .toBeNull();
    await expect.poll(() => shell.heldMessages.length).toBeGreaterThan(0);
    await expect.element(stopButtonIn(window)).not.toBeInTheDocument();

    await messageBoxIn(window).fill("/compact keep it short");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(async () => (await savedSession(host, sessionId()))?.queue.messages.length)
      .toBe(1);
    letThrough();

    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "waiting", line: "/compact keep it short" }]);
    await expect
      .element(regionIn(window).getByText("/compact keep it short"))
      .not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves a message an ordinary bubble when the user stopped the Turn and nothing tells whether the Harness took it", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: messageNotTaken,
    });
    const [first = "", second = ""] = await commands.recordedMessages(messageNotTaken);
    await sendIn(window, first);
    await playUntil(toolRunning);
    await sendIn(window, second);
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(2);

    const harness = await harnessOf(host);
    await expect
      .poll(async () => {
        await commands.advanceClock(host.url, 100);
        return commands.readByTheHarness(host.url, second);
      })
      .toBe(true);

    await stopButtonIn(window).click();
    const stopped = await playUntil(turnEnded);

    const inDoubt = userMessagesIn(stopped)[1];
    expect(inDoubt?.closing).toBe("cancelled");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect
      .poll(() => ({
        bubble: bubbleOf(inDoubt?.id)?.dataset["state"],
        shown: bubbleOf(inDoubt?.id)?.checkVisibility(),
        sentWhile: regionIn(window)
          .getByText(text("session.message.sentWhileWorking", { harness: harness.name }))
          .elements().length,
        notSent: regionIn(window).getByText(text("session.message.notSent")).elements().length,
      }))
      .toEqual({ bubble: "saved", shown: true, sentWhile: 1, notSent: 0 });
  });

  it("starts the next Turn with a message the Harness stopped before it read, whose bubble then stands there alone, and reads Not sent once that Turn has failed the same way", async () => {
    const { playUntil, window } = await sessionInWindow({ harnessStops: true });
    await sendIn(window, await commands.recordedMessage());
    await expect.element(stopButtonIn(window)).toBeVisible();

    await sendIn(window, "And one more thing");
    await playUntil((saved) => userMessagesIn(saved).length === 2);
    const next = await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    const [, unread, sentAgain] = userMessagesIn(next);
    expect(next.turns.map((turn) => turn.end?.reason)).toEqual(["completed", "failed"]);
    expect(sentAgain?.turnId).toBe(next.turns[1]?.id);
    await expect
      .poll(() => ({
        sentAgain: bubbleOf(sentAgain?.id)?.dataset["state"],
        unread: bubbleOf(unread?.id),
        shown: regionIn(window).getByText("And one more thing", { exact: true }).elements().length,
      }))
      .toEqual({ sentAgain: "notSent", unread: undefined, shown: 1 });
  });

  it("queues a message that starts with a Slash Command while a Turn runs, and says that Enter does; sends a path into the Turn", async () => {
    const { all, host, sessionId, watchBubbles, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect.poll(() => all("[data-state=sending]")).toHaveLength(0);
    const bubbles = watchBubbles();
    shell.held = "Chunk";

    await messageBoxIn(window).fill("/compact");
    await expect
      .element(sendButtonIn(window))
      .toHaveAttribute("title", text("session.messageBox.waits"));
    await userEvent.keyboard("{Enter}");

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "saving", line: "/compact" }]);
    expect(choicesToQueueSent()).toEqual([false, false]);
    letThrough();
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "/compact" }]);
    expect(bubbles.flat().filter((bubble) => bubble.startsWith("sending"))).toEqual([]);
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(1);

    await sendIn(window, "/Users/someone/file needs a look too");

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(2);
  });
});

const commandEnter = "{Meta>}{Enter}{/Meta}";

/** Has another Client queue messages in the Session, whose Turn runs. */
const queueByHost = async (
  host: RunningHost,
  sessionId: SessionId,
  texts: ReadonlyArray<string>,
) => {
  for (const each of texts) {
    const itemId = SessionItemId.make(crypto.randomUUID());
    await askHost(host, (client) =>
      client.SendMessage({ sessionId, itemId, text: each, queue: true }),
    );
  }
};

/** A Session whose Turn runs for as long as the journey does not move the clock. */
const sessionAtWork = async (recording = "second-turn") => {
  const opened = await sessionInWindow({ recording });
  const [first = "", second = ""] = await commands.recordedMessages(recording);
  await sendIn(opened.window, first);
  await expect.element(stopButtonIn(opened.window)).toBeVisible();
  await opened.playUntil((saved) => saved.turns.length === 1);
  return { ...opened, second };
};

/**
 * A Session with an ended Turn, opened again on a simulated crash: its Host stopped, and what it saved
 * was rewritten as a crash leaves it at the hand-over of the message that starts the next Turn, before
 * its first mark was saved or once it was `marked`.
 */
const openedAfterSimulatedCrash = async (marked: boolean) => {
  const { host, playUntil, second, sessionId, window } = await sessionAtWork();
  await playUntil(allTurnsEnded);
  await sendIn(window, second);
  await expect.poll(async () => (await savedSession(host, sessionId()))?.turns.length).toBe(2);
  await queueByHost(host, sessionId(), ["Later."]);
  let working: Awaited<ReturnType<typeof savedSession>>;
  await expect
    .poll(async () => {
      working = await savedSession(host, sessionId());
      const sent = userMessagesIn(working);
      return {
        sent: sent.map(({ content }) => content),
        turns: working?.turns.map(({ end, id }) => ({
          ended: end !== null,
          messages: sent.flatMap(({ turnId }, at) => (turnId === id ? [at] : [])),
        })),
        queue: working?.queue,
      };
    })
    .toMatchObject({
      sent: [{ _tag: "UserMessage" }, { text: second }],
      turns: [
        { ended: true, messages: [0] },
        { ended: false, messages: [1] },
      ],
      queue: { held: false, messages: [{ text: "Later." }] },
    });
  const [first, last] = userMessagesIn(working);
  if (first === undefined || last === undefined) {
    throw new Error("The Session does not hold both messages.");
  }
  await commands.stopHost(host.url);
  expect(await commands.leaveAsKilledAtTheHandOver(host.dataFolder, last.id, marked)).toEqual({
    openTurns: [last.turnId],
    messageClosing: null,
    firstMark: marked,
    secondMark: false,
  });
  const next = await startHost({ dataFolder: host.dataFolder });
  const again = openWindow();
  await expect
    .element(queueIn(again.window).getByRole("button", { name: text("session.queue.paused") }))
    .toBeVisible();
  return { ...again, next, first, last, second };
};

describe("the queue above the message box", () => {
  it("⌘Enter queues while a Turn runs: the message stands in the queue and not in the conversation, and once the Turn has ended it starts the next one and leaves the queue", async () => {
    const { all, host, playUntil, second, sessionId, window } = await sessionAtWork();
    await expectEnterSays(window, "session.messageBox.enterSends");

    await messageBoxIn(window).fill(second);
    await userEvent.keyboard(commandEnter);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: second }]);
    expect(choicesToQueueSent()).toEqual([false, true]);
    await expect
      .element(queueIn(window).getByRole("button", { name: text("session.queue.queued") }))
      .toHaveAttribute("aria-expanded", "true");
    expect(regionIn(window).getByText(second, { exact: true }).query()).toBeNull();
    expect(userMessagesIn(await savedSession(host, sessionId()))).toHaveLength(1);
    const next = await playUntil((saved) => saved.turns.length === 2);
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    const taken = userMessagesIn(next)[1];
    await expect.poll(() => bubbleOf(taken?.id)?.dataset["state"]).toBe("saved");
    const finished = await playUntil(allTurnsEnded);
    expect(finished.turns).toHaveLength(2);
    await expect.element(regionIn(window).getByText("teapot", { exact: true })).toBeVisible();
  });

  it("with the setting swapped, also by another Client, Enter queues and ⌘Enter sends into the Turn, and the message box says so", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: messageIntoTurn,
    });
    const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
    await sendIn(window, first);
    await playUntil(toolRunning);
    await expectEnterSays(window, "session.messageBox.enterSends");

    await askHost(host, (client) => client.ChangeBenchSettings({ enterWhileTurnRuns: "queue" }));
    await expectEnterSays(window, "session.messageBox.enterQueues");
    await sendIn(window, "Later.");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Later." }]);
    await messageBoxIn(window).fill(second);
    await expect
      .element(sendButtonIn(window))
      .toHaveAttribute("title", text("session.messageBox.enterQueues"));
    await userEvent.keyboard(commandEnter);

    await expect.element(regionIn(window).getByText(second, { exact: true })).toBeVisible();
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(2);
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Later." }]);
  });

  it("⌘Enter sends as Enter does while no Turn runs, and Shift+Enter makes a new line while one does", async () => {
    const { playUntil, window } = await sessionInWindow();
    await messageBoxIn(window).fill(await commands.recordedMessage());
    await userEvent.keyboard(commandEnter);
    await playUntil((saved) => saved.turns.length === 1);
    await expect.element(stopButtonIn(window)).toBeVisible();

    await messageBoxIn(window).fill("one");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}two");

    await expect.element(messageBoxIn(window)).toHaveValue("one\ntwo");
    await expect.element(queueIn(window)).not.toBeInTheDocument();
  });

  it("shows a message being saved in the queue at once, with an empty message box and no bubble, and as waiting once the Host saved it", async () => {
    const { all, window } = await sessionAtWork();
    shell.held = "Chunk";

    await messageBoxIn(window).fill("Next.");
    await userEvent.keyboard(commandEnter);

    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "saving", line: "Next." }]);
    await expect.element(queueIn(window).getByText(text("session.queue.saving"))).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("");
    expect(regionIn(window).getByText("Next.", { exact: true }).query()).toBeNull();
    letThrough();
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Next." }]);
  });

  it("shows no Turn as running once it has ended while a message is still on its way to the queue", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionAtWork();
    const harness = await harnessOf(host);
    shell.messagesOnTheirWay = [];

    await messageBoxIn(window).fill("Next.");
    await userEvent.keyboard(commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "saving", line: "Next." }]);
    await playUntil(allTurnsEnded);

    await expect.element(stopButtonIn(window)).not.toBeInTheDocument();
    await expect
      .element(messageBoxIn(window))
      .toHaveAttribute(
        "placeholder",
        text("session.messageBox.placeholder", { harness: harness.name }),
      );
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "saving", line: "Next." }]);
    letMessagesGo();
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(2);
    await expect.element(queueIn(window)).not.toBeInTheDocument();
  });

  it("sends nothing but a Slash Command, which can only wait, after a reload while a Turn runs, until the Host has told what Enter does, and then queues where that is the setting", async () => {
    const { all, host, reload, sessionId, window } = await sessionAtWork();
    const harness = await harnessOf(host);
    await askHost(host, (client) => client.ChangeBenchSettings({ enterWhileTurnRuns: "queue" }));
    await expectEnterSays(window, "session.messageBox.enterQueues");
    shell.held = "OpenBenchSettings";
    await reload();
    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect.poll(() => shell.heldMessages.length).toBeGreaterThan(0);
    await expect
      .element(messageBoxIn(window))
      .toHaveAttribute(
        "placeholder",
        text("session.messageBox.placeholder", { harness: harness.name }),
      );
    await messageBoxIn(window).fill("/compact");
    await userEvent.keyboard(commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "/compact" }]);
    const sentBefore = shell.requests.filter((name) => name === "SendMessage").length;

    await messageBoxIn(window).fill("Later.");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(commandEnter);

    await expect.element(sendButtonIn(window)).toBeDisabled();
    await expect.element(messageBoxIn(window)).toHaveValue("Later.");
    expect(shell.requests.filter((name) => name === "SendMessage")).toHaveLength(sentBefore);
    letThrough();
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([
        { state: "waiting", line: "/compact" },
        { state: "waiting", line: "Later." },
      ]);
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).length)
      .toBe(1);
  });

  it("says as soon as Stop is pressed that a message waits, and shows one sent then in the queue alone, though the Host has told nothing of the stop yet", async () => {
    const { all, playUntil, watchBubbles, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await expectEnterSays(window, "session.messageBox.enterSends");
    const bubbles = watchBubbles();
    shell.held = "Chunk";

    await stopButtonIn(window).click();

    await expectEnterSays(window, "session.messageBox.waits");
    await sendIn(window, "After the stop.");
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "saving", line: "After the stop." }]);
    expect(choicesToQueueSent()).toEqual([false, false]);
    expect(bubbles.flat().filter((bubble) => bubble.startsWith("sending"))).toEqual([]);
    letThrough();
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "waiting", line: "After the stop." }]);
  });

  it("says in every Window of the Host that a message waits while the Turn is being stopped, and shows one sent there in the queue alone", async () => {
    const { address, host, playUntil, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    const beside = openWindow(address(), 600, { beside: true });
    await expectEnterSays(beside.window, "session.messageBox.enterSends");
    const bubbles = beside.watchBubbles();

    await stopButtonIn(window).click();

    await expectEnterSays(window, "session.messageBox.waits");
    await expectEnterSays(beside.window, "session.messageBox.waits");
    await sendIn(beside.window, "Sent beside.");
    await expect
      .poll(() => queuedRowsIn(beside.all))
      .toEqual([{ state: "waiting", line: "Sent beside." }]);
    expect(choicesToQueueSent()).toEqual([false, false]);
    await expect
      .poll(async () =>
        (await savedSession(host, sessionId()))?.turns.map(({ end, stopping }) => ({
          end,
          stopping,
        })),
      )
      .toEqual([{ end: null, stopping: true }]);
    expect(bubbles.flat().filter((bubble) => bubble.startsWith("sending"))).toEqual([]);
  });

  it("⌘Enter queues the Slash Command as typed while the menu is open, and Enter puts the active one into the message box", async () => {
    const { all, window } = await sessionWithSlashCommands();
    await sendIn(window, await commands.recordedMessage(slashCommands));
    await expect.element(stopButtonIn(window)).toBeVisible();

    await messageBoxIn(window).fill(`/${foldersOwnCommand}`);
    await expect.element(slashMenuIn(window)).toBeVisible();
    await expect.poll(() => menuRowsIn(all).active).toBe(0);
    await userEvent.keyboard(commandEnter);

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "waiting", line: `/${foldersOwnCommand}` }]);
    await messageBoxIn(window).fill(`/${foldersOwnCommand}`);
    await expect.element(slashMenuIn(window)).toBeVisible();
    await expect.poll(() => menuRowsIn(all).active).toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue(`/${foldersOwnCommand} `);
    await expect.poll(() => queuedRowsIn(all)).toHaveLength(1);
  });

  it("puts a message the Host does not queue back into the message box, with its image and the reason", async () => {
    const { all, host, sessionId, view, window } = await sessionAtWork();
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    const [id = ""] = await untilImagesKept(sessionId());
    await commands.removeStoredImage(host.dataFolder, id);

    await messageBoxIn(window).fill("Look at this.");
    await userEvent.keyboard(commandEnter);

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.imageNotFound"));
    await expect.element(messageBoxIn(window)).toHaveValue("Look at this.");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => queuedRowsIn(all)).toEqual([]);
  });

  it("says in DM Bench's own words why a Queued Message went to no Harness as its Turn was to start, and pauses the queue", async () => {
    const { all, host, playUntil, sessionId, view, window } = await sessionAtWork();
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).fill("Look at this.");
    await userEvent.keyboard(commandEnter);
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "waiting", line: "Look at this." }]);
    await queueByHost(host, sessionId(), ["Behind it."]);
    const imageOfTheQueued = async () =>
      (await savedSession(host, sessionId()))?.queue.messages.find(
        (message) => message.text === "Look at this.",
      )?.images[0]?.id ?? "";
    await expect.poll(imageOfTheQueued).not.toBe("");

    await commands.removeStoredImage(host.dataFolder, await imageOfTheQueued());
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect
      .poll(() => all("[data-turn-end=failed]").map((end) => end.textContent))
      .toEqual([text("session.refused.imageNotFound")]);
    await expect
      .element(queueIn(window).getByRole("button", { name: text("session.queue.paused") }))
      .toBeVisible();
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Behind it." }]);
  });

  it("shows a message's images as a count beside its first line, and one of images alone as that count", async () => {
    const { all, view, window } = await sessionAtWork();
    const [circle] = await imageFilesOf(imageDescribed);
    const twice = circle === undefined ? [] : [circle, { ...circle, name: "second.png" }];

    pickFiles(view(), twice);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await messageBoxIn(window).fill("Look at these.");
    await userEvent.keyboard(commandEnter);
    await expect
      .element(
        queueIn(window).getByRole("img", { name: text("session.queue.images", { count: "2" }) }),
      )
      .toBeVisible();
    pickFiles(view(), twice.slice(1));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).click();
    await userEvent.keyboard(commandEnter);

    await expect
      .poll(() => queuedRowsIn(all).map(({ line }) => line))
      .toEqual(["Look at these.", text("session.queue.oneImage")]);
  });

  it("folds to its head with how many wait and opens again, cuts a message to its first line and shows all of it on demand, and scrolls when long", async () => {
    const { all, host, sessionId, window } = await sessionAtWork();
    const line = `  ${"An indented first line that goes on ".repeat(12)}`;
    const long = `\n${line}\n\n  and a second one \n`;
    await queueByHost(host, sessionId(), [
      long,
      "Short.",
      ...Array.from({ length: 18 }, (_, place) => `Message ${place + 3}`),
    ]);
    await expect.poll(() => queuedRowsIn(all)).toHaveLength(20);

    await expect
      .poll(() => {
        const list = all("[data-queue-dock] ul")[0];
        return (list?.scrollHeight ?? 0) > (list?.clientHeight ?? 0);
      })
      .toBe(true);
    await expect.poll(() => queuedRowsIn(all)[0]?.line).toBe(line);
    const showsWhole = queueIn(window).getByRole("button", {
      name: text("session.queue.showWhole"),
    });
    await expect.poll(() => showsWhole.elements().length).toBe(1);
    await showsWhole.click();
    await expect.poll(() => queuedRowsIn(all)[0]?.line).toBe(long);
    await queueIn(window)
      .getByRole("button", { name: text("session.queue.showLess") })
      .click();
    await expect.poll(() => queuedRowsIn(all)[0]?.line).toBe(line);

    const head = queueIn(window).getByRole("button").first();
    await head.click();
    await expect.element(head).toHaveAttribute("aria-expanded", "false");
    await expect.element(head).toMatchTextContent(text("session.queue.waiting", { count: "20" }));
    await expect.poll(() => queuedRowsIn(all)).toEqual([]);
    await head.click();
    await expect.poll(() => queuedRowsIn(all)).toHaveLength(20);
  });

  it("reads Paused after a Stop, also after a reload and a restart of the Host, until a message is sent, which goes first", async () => {
    const { host, playUntil, reload, second, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await queueByHost(host, sessionId(), ["Behind it."]);
    await expect.element(queueIn(window)).toBeVisible();

    await stopButtonIn(window).click();
    await playUntil(turnEnded);

    const pausedIn = (shown: FrameLocator) =>
      queueIn(shown).getByRole("button", { name: text("session.queue.paused") });
    await expect.element(pausedIn(window)).toBeVisible();
    await reload();
    await expect.element(pausedIn(window)).toBeVisible();
    await commands.stopHost(host.url);
    const next = await startHost({ dataFolder: host.dataFolder, recording: stoppedTurn });
    const again = openWindow();
    await expect.element(pausedIn(again.window)).toBeVisible();
    await expect
      .poll(() => queuedRowsIn(again.all))
      .toEqual([{ state: "waiting", line: "Behind it." }]);
    await sendIn(again.window, second);

    await expect.element(regionIn(again.window).getByText(second, { exact: true })).toBeVisible();
    await expect
      .element(queueIn(again.window).getByRole("button", { name: text("session.queue.queued") }))
      .toBeVisible();
    const saved = await savedSession(next, sessionIdIn(again.address()));
    expect(saved?.queue).toMatchObject({ held: false, messages: [{ text: "Behind it." }] });
  });

  it("reads Paused after a crash and lists a message never handed over first, which the conversation shows no more, nor the Turn it was to start", async () => {
    const { address, all, first, last, next, second, window } =
      await openedAfterSimulatedCrash(false);

    await expect
      .poll(() => ({
        queued: queuedRowsIn(all),
        firstBubble: bubbleOf(first.id)?.dataset["state"],
        turns: all("[data-turn]").length,
        lastBubble: bubbleOf(last.id),
        lastText: regionIn(window).getByText(second, { exact: true }).query(),
        cutLine: regionIn(window).getByText(text("session.turn.cut")).query(),
      }))
      .toEqual({
        queued: [
          { state: "waiting", line: second },
          { state: "waiting", line: "Later." },
        ],
        firstBubble: "saved",
        turns: 1,
        lastBubble: undefined,
        lastText: null,
        cutLine: null,
      });
    const saved = await savedSession(next, sessionIdIn(address()));
    expect(userMessagesIn(saved).map(({ id }) => id)).toContain(last.id);
  });

  it("shows a message possibly handed over before a crash as any other, with no mark and no control, above the Turn that was cut off", async () => {
    const { all, first, last, second, window } = await openedAfterSimulatedCrash(true);

    await expect.element(regionIn(window).getByText(text("session.turn.cut"))).toBeVisible();
    await expect
      .poll(() => ({
        queued: queuedRowsIn(all),
        lastText: bubbleOf(last.id)?.textContent,
        turns: all("[data-turn]").length,
        drawnAlike: drawnBubble(first) !== undefined && drawnBubble(last) === drawnBubble(first),
        control: bubbleOf(last.id)?.querySelector("button"),
      }))
      .toEqual({
        queued: [{ state: "waiting", line: "Later." }],
        lastText: second,
        turns: 2,
        drawnAlike: true,
        control: null,
      });
  });

  it("says on the row of a message that waits for the background tasks why it does, while the head reads Paused and gives no reason", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: backgroundTaskStopped,
    });
    const [first = ""] = await commands.recordedMessages(backgroundTaskStopped);
    await sendIn(window, first);
    await playUntil(requestWaiting);
    await queueByHost(host, sessionId(), ["In another mode."]);
    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "fullAccess" }),
    );
    await buttonIn(window, "session.request.allow").click();
    await playUntil((saved) => saved.queue.held);

    await expect
      .element(queueIn(window).getByText(text("session.queue.waitsForBackgroundTasks")))
      .toBeVisible();
    await expect
      .element(queueIn(window).getByRole("button", { name: text("session.queue.paused") }))
      .toHaveTextContent(text("session.queue.paused"));
    await expect.element(tasksDockIn(window)).toBeVisible();
    await expect
      .poll(() => queuedRowsIn(all))
      .toEqual([{ state: "waiting", line: "In another mode." }]);
    await expect
      .poll(() => docksIn(all))
      .toEqual(["data-background-dock", "data-queue-dock", "the message box"]);
  });

  it("stands right above the message box, below the todo list's line, which stands below the background tasks'", async () => {
    const { all, host, playUntil, reload, sessionId, window } = await sessionInWindow({
      recording: todoListLong,
    });
    await sendIn(window, await commands.recordedMessage(todoListLong));
    const working = await playUntil((saved) =>
      saved.items.some((item) => item.content._tag === "TodoList"),
    );
    await queueByHost(host, sessionId(), ["Behind it."]);
    const itsDocks = ["data-todo-dock", "data-queue-dock", "the message box"];
    await expect.poll(() => docksIn(all)).toEqual(itsDocks);

    // No recording has a todo list and a background task at once.
    shell.besideItsItems = {
      id: "a-background-task",
      rawId: null,
      turnId: working.turns[0]?.id,
      closing: null,
      position: 1000,
      subagent: null,
      content: {
        _tag: "BackgroundTask",
        kind: "command",
        title: "Serve the docs",
        asked: "serve",
        toolCall: null,
        activity: null,
        endLine: null,
        ranForMillis: null,
        startedAt: null,
      },
    };
    await reload();

    await expect.poll(() => docksIn(all)).toEqual(["data-background-dock", ...itsDocks]);
  });

  it("offers to show the whole of a message whose one line is cut by less than a pixel, and not of one that fits", async () => {
    const { all, host, sessionId, view, window } = await sessionAtWork();
    await queueByHost(host, sessionId(), ["A line that fits by itself"]);
    await expect.poll(() => queuedRowsIn(all)).toHaveLength(1);
    const showsWhole = queueIn(window).getByRole("button", {
      name: text("session.queue.showWhole"),
    });
    const line = view()?.document.querySelector<HTMLElement>("[data-queued] p");
    const range = view()?.document.createRange();
    if (line === null || line === undefined || range === undefined) {
      throw new Error("The queue shows no line.");
    }
    range.selectNodeContents(line);
    const textWidth = () => range.getBoundingClientRect().width;
    const cutBy = () => textWidth() - line.getBoundingClientRect().width;
    await expect.poll(cutBy).toBeLessThanOrEqual(0);
    await afterTwoFrames(view());
    await expect.element(showsWhole).not.toBeInTheDocument();

    line.style.width = `${textWidth() - 0.25}px`;

    await expect.poll(cutBy).toBeCloseTo(0.25);
    await expect.poll(() => line.scrollWidth - line.clientWidth).toBe(0);
    await expect.element(showsWhole).toBeVisible();
  });
});

const untilImagesKept = async (sessionId: SessionId) => {
  await expect.poll(() => imagesKeptOf(sessionId)).not.toHaveLength(0);
  return imagesKeptOf(sessionId);
};

// The recording of a scratch folder with a command of its own: Claude Code's start-up answer
// with its own commands and the folder's, and that command sent with a name.
const slashCommands = "slash-commands";
const foldersOwnCommand = "scratch-greeting";

const slashMenuIn = (window: FrameLocator) =>
  window.getByRole("listbox", { name: text("session.slashCommands") });

const menuRowsIn = (all: (selector: string) => ReadonlyArray<Element>) => {
  const rows = all("[role=option]");
  return {
    names: rows.map((row) => row.querySelector("span")?.textContent ?? ""),
    active: rows.findIndex((row) => row.getAttribute("aria-selected") === "true"),
  };
};

const sessionWithSlashCommands = async () => {
  const opened = await sessionInWindow({ recording: slashCommands });
  const told = await untilDeclared(opened.host, opened.sessionId());
  const { harness } = await askHost(opened.host, (client) => client.DescribeHost());
  const harnessName = harness?.name ?? "";
  await expect
    .element(messageBoxIn(opened.window))
    .toHaveAttribute(
      "placeholder",
      text("session.messageBox.placeholderWithSlashCommands", { harness: harnessName }),
    );
  return { ...opened, told, harnessName };
};

const menuEndsAbove = (all: (selector: string) => ReadonlyArray<Element>, above: string) => {
  const menu = all(`[role=listbox][aria-label="${text("session.slashCommands")}"]`)[0];
  const under = all(above)[0];
  return (
    menu !== undefined &&
    under !== undefined &&
    menu.getBoundingClientRect().bottom <= under.getBoundingClientRect().top
  );
};

const onlyDescriptionsHold = (
  commands: ReadonlyArray<{
    readonly name: string;
    readonly otherNames: ReadonlyArray<string>;
    readonly description: string;
  }>,
  word: string,
) =>
  commands.flatMap(({ name, otherNames, description }) =>
    description.toLowerCase().includes(word) &&
    ![name, ...otherNames].some((each) => each.toLowerCase().includes(word))
      ? [`/${name}`]
      : [],
  );

const fontOfBubble = (all: (selector: string) => ReadonlyArray<Element>, message: string) => {
  const bubble = all("[data-kind=UserMessage] [data-slot=bubble-content]").find(
    (element) => element.textContent === message,
  );
  return bubble === undefined ? undefined : getComputedStyle(bubble).fontFamily;
};

describe("the menu of Slash Commands", () => {
  it("opens on / at the start of a message in a new Session before its first message, with every command the Harness declares in the folder in its order but those DM Bench holds back, each row with /name, the hint for its arguments and its description, and the placeholder offers it while no Turn runs", async () => {
    const { all, told, window } = await sessionWithSlashCommands();
    const declared = told.declared.slashCommands.filter(({ name }) => name !== "clear");

    await messageBoxIn(window).fill("/");

    await expect.element(slashMenuIn(window)).toBeVisible();
    expect(menuRowsIn(all)).toEqual({
      names: declared.map(({ name }) => `/${name}`),
      active: 0,
    });
    const own = window.getByRole("option").filter({ hasText: `/${foldersOwnCommand}` });
    // The name, the hint for its arguments and the description, in that order.
    await expect
      .element(own)
      .toHaveTextContent(
        `/${foldersOwnCommand}<name>Greets someone by name, in one word and the name (project)`,
      );
    expect(declared.map(({ origin }) => origin)).toContain("harness");

    await messageBoxIn(window).fill("/compact now");

    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    await messageBoxIn(window).fill("/Users/someone");
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    await messageBoxIn(window).fill("a /");
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
  });

  it("narrows as the name is typed: names that begin with it first, other names among them, then names that contain it, then descriptions, the first active, which Enter writes; with no match it says so, and Enter sends the message as typed, a name the menu does not hold, in the monospace font", async () => {
    const { all, host, sessionId, window } = await sessionWithSlashCommands();

    await messageBoxIn(window).fill("/SET");

    // /config is also /settings; /clear, also /reset, is held back.
    await expect
      .poll(() => menuRowsIn(all).names.slice(0, 3))
      .toEqual(["/config", "/auto-mode-setup", "/goal"]);
    expect(menuRowsIn(all).active).toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue("/config ");

    await messageBoxIn(window).fill("/no-such-command-here");

    const noMatch = window.getByText(
      text("session.slashCommands.noMatch", { typed: "no-such-command-here" }),
    );
    await expect.element(noMatch).toBeVisible();
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    expect(menuRowsIn(all).names).toEqual([]);
    await userEvent.keyboard("{Enter}");

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect
      .poll(async () =>
        userMessagesIn(await savedSession(host, sessionId())).map(({ content }) =>
          content._tag === "UserMessage" ? content.text : "",
        ),
      )
      .toEqual(["/no-such-command-here"]);
    await expect.poll(() => fontOfBubble(all, "/no-such-command-here")).toContain("Mono");
  });

  it("moves with the arrows, wrapping around; Enter and Tab each write /name and a space in place of the word, close the menu and send nothing; a click picks a row", async () => {
    const { all, host, sessionId, told, window } = await sessionWithSlashCommands();
    const names = told.declared.slashCommands
      .map(({ name }) => name)
      .filter((name) => name !== "clear");

    await messageBoxIn(window).fill("/");
    await expect
      .poll(() => menuRowsIn(all))
      .toEqual({ names: names.map((name) => `/${name}`), active: 0 });
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(() => menuRowsIn(all).active).toBe(names.length - 1);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.poll(() => menuRowsIn(all).active).toBe(1);
    await userEvent.keyboard("{Enter}");

    await expect.element(messageBoxIn(window)).toHaveValue(`/${names[1] ?? ""} `);
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();

    await messageBoxIn(window).fill("/greet");
    await expect.poll(() => menuRowsIn(all).names).toEqual([`/${foldersOwnCommand}`]);
    await userEvent.keyboard("{Tab}");

    await expect.element(messageBoxIn(window)).toHaveValue(`/${foldersOwnCommand} `);
    await expect.element(messageBoxIn(window)).toHaveFocus();

    await messageBoxIn(window).fill("/co");
    await window.getByRole("option").filter({ hasText: "/context" }).click();

    await expect.element(messageBoxIn(window)).toHaveValue("/context ");
    await expect.element(messageBoxIn(window)).toHaveFocus();
    expect(userMessagesIn(await savedSession(host, sessionId()))).toEqual([]);
  });

  it("a word only descriptions hold lists their commands with no row active, also under the pointer: Enter sends the message as typed and Tab leaves it as typed; a row arrowed to or clicked is picked, and the row arrowed to is let go when the word changes", async () => {
    const { all, host, sessionId, told, window } = await sessionWithSlashCommands();
    const names = onlyDescriptionsHold(told.declared.slashCommands, "conversation");
    expect(names).toEqual(["/compact", "/rename"]);
    const typedAndNoneActive = async () => {
      await messageBoxIn(window).fill("/conversation");
      await expect.poll(() => menuRowsIn(all)).toEqual({ names, active: -1 });
      await expect.element(messageBoxIn(window)).not.toHaveAttribute("aria-activedescendant");
    };

    await typedAndNoneActive();
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(() => menuRowsIn(all).active).toBe(1);
    await userEvent.keyboard("{Tab}");
    await expect.element(messageBoxIn(window)).toHaveValue("/rename ");

    await typedAndNoneActive();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => menuRowsIn(all).active).toBe(0);
    await userEvent.keyboard("s{Backspace}");
    await expect.element(messageBoxIn(window)).toHaveValue("/conversation");
    await expect.poll(() => menuRowsIn(all)).toEqual({ names, active: -1 });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(messageBoxIn(window)).toHaveValue("/compact ");

    await typedAndNoneActive();
    await window.getByRole("option").filter({ hasText: "/rename" }).click();
    await expect.element(messageBoxIn(window)).toHaveValue("/rename ");

    await typedAndNoneActive();
    await userEvent.keyboard("{Tab}");
    await expect.element(messageBoxIn(window)).not.toHaveFocus();
    await expect.element(messageBoxIn(window)).toHaveValue("/conversation");
    expect(userMessagesIn(await savedSession(host, sessionId()))).toEqual([]);

    await typedAndNoneActive();
    await userEvent.hover(window.getByRole("option").filter({ hasText: "/rename" }));
    await expect.poll(() => menuRowsIn(all).active).toBe(-1);
    await userEvent.keyboard("{Enter}");

    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect
      .poll(async () =>
        userMessagesIn(await savedSession(host, sessionId())).map(({ content }) =>
          content._tag === "UserMessage" ? content.text : "",
        ),
      )
      .toEqual(["/conversation"]);
  });

  it("stands above why the last request failed", async () => {
    const { all, host, window } = await sessionWithSlashCommands();
    await commands.stopHost(host.url);
    await planSwitchIn(window).click();
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notChanged.unreachable"));

    await messageBoxIn(window).fill("/co");

    await expect.poll(() => menuEndsAbove(all, "[role=alert]")).toBe(true);
  });

  it("Escape closes the menu until the word changes and stops no Turn; the command picked and sent is answered, its bubble in the monospace font", async () => {
    const { all, playUntil, window } = await sessionWithSlashCommands();
    const [message = ""] = await commands.recordedMessages(slashCommands);

    await messageBoxIn(window).fill("/scr");
    await expect.poll(() => menuRowsIn(all).names[0]).toBe(`/${foldersOwnCommand}`);
    await userEvent.keyboard("{Escape}");

    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue("/scr");
    await userEvent.keyboard("a");
    await expect.element(slashMenuIn(window)).toBeVisible();
    await userEvent.keyboard("{Backspace}{Enter}Ada");
    await expect.element(messageBoxIn(window)).toHaveValue(message);
    await userEvent.keyboard("{Enter}");

    await expect.element(stopButtonIn(window)).toBeVisible();
    await expectEnterSays(window, "session.messageBox.enterSends");
    await messageBoxIn(window).fill("/");
    await expect.element(slashMenuIn(window)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    await expect.element(stopButtonIn(window)).toBeVisible();
    await messageBoxIn(window).fill("");

    const saved = await playUntil(turnEnded);

    expect(saved.turns.map((turn) => turn.end?.reason)).toEqual(["completed"]);
    expect(answerOf(saved.items)?.content).toMatchObject({ text: "hello Ada" });
    await expect.poll(() => fontOfBubble(all, message)).toContain("Mono");
  });
});

const heldBackNoticeIn = (window: FrameLocator, command: string) =>
  window.getByText(text("session.commandHeldBack", { command }));

describe("the commands DM Bench holds back", () => {
  it("keeps /clear in the message box with its notice, also with words after it, sends and saves nothing, and shows nothing in the conversation", async () => {
    const { all, host, sessionId, window } = await sessionWithSlashCommands();

    await sendIn(window, "/clear");

    await expect.element(messageBoxIn(window)).toHaveValue("/clear");
    await expect.element(heldBackNoticeIn(window, "clear")).toBeVisible();
    await expect.element(sendButtonIn(window)).toBeDisabled();

    await sendIn(window, "/clear and start over");

    await expect.element(messageBoxIn(window)).toHaveValue("/clear and start over");
    await expect.element(heldBackNoticeIn(window, "clear")).toBeVisible();
    await commands.advanceClock(host.url, 1000);
    expect(userMessagesIn(await savedSession(host, sessionId()))).toEqual([]);
    expect(all("[data-kind=UserMessage]")).toEqual([]);

    await messageBoxIn(window).fill("/clearly not held back");

    await expect.element(heldBackNoticeIn(window, "clear")).not.toBeInTheDocument();
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("leaves /clear, /new and /reset out of the menu, lists a /new of the user's own, and still lists the commands that begin with a held-back name", async () => {
    const withoutOwn = await sessionInWindow({
      recording: slashCommands,
      usersOwnCommands: ["new-feature"],
    });
    await untilDeclared(withoutOwn.host, withoutOwn.sessionId());
    const namesWithout = () => menuRowsIn(withoutOwn.all).names;
    await messageBoxIn(withoutOwn.window).fill("/");

    await expect
      .poll(() => {
        const names = namesWithout();
        return {
          listsOwn: names.includes("/new-feature") && names.includes("/compact"),
          heldBack: names.filter((name) => ["/clear", "/new", "/reset"].includes(name)),
        };
      })
      .toEqual({ listsOwn: true, heldBack: [] });
    await messageBoxIn(withoutOwn.window).fill("/new");
    // Not /init, whose description holds "new".
    await expect.poll(namesWithout).toEqual(["/new-feature"]);
    expect(heldBackNoticeIn(withoutOwn.window, "new").query()).not.toBeNull();
    await expect.poll(() => menuEndsAbove(withoutOwn.all, "[data-held-back]")).toBe(true);
    await messageBoxIn(withoutOwn.window).fill("/reset");
    await expect.element(heldBackNoticeIn(withoutOwn.window, "reset")).toBeVisible();
    await expect.element(slashMenuIn(withoutOwn.window)).not.toBeInTheDocument();

    const withOwn = await sessionInWindow({ recording: slashCommands, usersOwnCommands: ["new"] });
    await untilDeclared(withOwn.host, withOwn.sessionId());
    await messageBoxIn(withOwn.window).fill("/");
    await expect
      .poll(() => {
        const names = menuRowsIn(withOwn.all).names;
        return {
          listsOwn: names.includes("/new"),
          heldBack: names.filter((name) => ["/clear", "/reset"].includes(name)),
        };
      })
      .toEqual({ listsOwn: true, heldBack: [] });
    await messageBoxIn(withOwn.window).fill("/new");
    await expect.element(sendButtonIn(withOwn.window)).toBeEnabled();
    expect(heldBackNoticeIn(withOwn.window, "new").query()).toBeNull();
  });

  it("offers no command whose description alone holds the word of /clear, /new or /reset beside their notice, and keeps each in the message box on the arrow keys, Tab and Enter", async () => {
    const { all, host, sessionId, window } = await sessionInWindow({
      recording: slashCommands,
      usersOwnCommands: [
        { name: "wayfinder", description: "Plan a route until the destination is clear" },
        { name: "tidy", description: "Start a new branch and reset it to main" },
      ],
    });
    const told = await untilDeclared(host, sessionId());
    await messageBoxIn(window).fill("/wayf");
    await expect.poll(() => menuRowsIn(all).names).toEqual(["/wayfinder"]);

    for (const command of ["clear", "new", "reset"]) {
      expect(onlyDescriptionsHold(told.declared.slashCommands, command).length).toBeGreaterThan(0);
      await messageBoxIn(window).fill(`/${command}`);
      await expect.element(heldBackNoticeIn(window, command)).toBeVisible();
      await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
      await userEvent.keyboard("{ArrowDown}");
      await userEvent.keyboard("{Tab}");
      await userEvent.click(messageBoxIn(window));
      await userEvent.keyboard("{ArrowUp}");
      await userEvent.keyboard("{Enter}");

      await expect.element(messageBoxIn(window)).toHaveValue(`/${command}`);
      await expect.element(heldBackNoticeIn(window, command)).toBeVisible();
      await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    }
    await commands.advanceClock(host.url, 1000);
    expect(userMessagesIn(await savedSession(host, sessionId()))).toEqual([]);
  });
});

describe("the Harness's own commands in the session view", () => {
  it("/rename changes the title in the sidebar and above the conversation without a reload", async () => {
    const { all, playUntil, sessionId, window } = await sessionInWindow({
      recording: "slash-rename",
    });
    const [first = "", rename = ""] = await commands.recordedMessages("slash-rename");
    await sendIn(window, first);
    await playUntil(turnEnded);
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe(cutShort(first));
    await expect.element(headIn(window)).toHaveTextContent(cutShort(first));

    await sendIn(window, rename);
    await playUntil((saved) => allTurnsEnded(saved) && saved.turns.length === 2);

    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Lighthouse notes");
    await expect.element(headIn(window)).toHaveTextContent("Lighthouse notes");
    await expect
      .element(regionIn(window).getByText("Session renamed to: Lighthouse notes"))
      .toBeVisible();
  });

  it("draws a line across the conversation after /compact, also after a reload", async () => {
    const { playUntil, reload, window } = await sessionInWindow({ recording: "slash-compact" });
    const [first = "", compact = ""] = await commands.recordedMessages("slash-compact");
    await sendIn(window, first);
    await playUntil(turnEnded);
    // Enter would pick /compact in the menu, which Escape closes.
    await messageBoxIn(window).fill(compact);
    await userEvent.keyboard("{Escape}{Enter}");
    await playUntil((saved) => allTurnsEnded(saved) && saved.turns.length === 2);
    const line = regionIn(window).getByText(
      text("session.compactedTokens", { before: "25k", after: "8.5k" }),
    );

    await expect.element(line).toBeVisible();
    await reload();
    await expect.element(line).toBeVisible();
  });
});

const sidebarOf = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-project]").map((project) => {
    const label = project.querySelector("span");
    return {
      name: label?.textContent,
      path: label?.getAttribute("title"),
      sessions: [...project.querySelectorAll<HTMLElement>("[data-session]")].map(
        (row) => row.dataset["session"],
      ),
    };
  });

const rowIn = (all: (selector: string) => ReadonlyArray<Element>, sessionId: string) => {
  const row = all(`[data-session="${sessionId}"]`)[0];
  return row === undefined
    ? undefined
    : {
        title: row.querySelector("[data-title]")?.textContent,
        open: row.getAttribute("aria-current") === "page",
      };
};

// The recording of a first message with the answer of its title call, and the title the
// Harness made in it.
const titleCall = "title-call";
const madeTitle = "Cat Who Learned to Bake Bread";

const headIn = (window: FrameLocator) =>
  window.getByRole("banner").getByRole("heading", { level: 1 });

const cutShort = (message: string) => {
  const collapsed = message.replaceAll(/\s+/gu, " ").trim();
  return collapsed.length <= 50 ? collapsed : `${collapsed.slice(0, 50).trimEnd()}…`;
};

describe("the sidebar", () => {
  it("shows the Projects by their folders' names with the full path on hover, each with its Sessions, the newest activity first, and the order holds still while an answer streams", async () => {
    const host = await startHost();
    const [inApp, inSite, newer] = await startSessions(host, [app, site, app]);
    const { all, shownAnswer, window } = openWindow(
      addressOf(await hostIdOf(host), inApp?.id ?? ""),
    );
    await setAsRecorded(host, inApp?.id ?? SessionId.make(""), window);

    await expect
      .poll(() => sidebarOf(all))
      .toEqual([
        { name: "app", path: app, sessions: [newer?.id, inApp?.id] },
        { name: "site", path: site, sessions: [inSite?.id] },
      ]);
    await sendIn(window, await commands.recordedMessage());

    // The message is the newest activity of its Project.
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toEqual([inApp?.id, newer?.id]);
    const orders: Array<ReadonlyArray<string | undefined>> = [];
    await playUntilIn(host, () => inApp?.id ?? SessionId.make(""))(turnEnded, async (saved) => {
      if (answerArriving(saved)) {
        await expect.poll(shownAnswer).not.toBeNull();
        orders.push(sidebarOf(all).flatMap((project) => project.sessions));
      }
    });
    expect(orders.length).toBeGreaterThanOrEqual(2);
    expect(new Set(orders.map((order) => order.join()))).toEqual(
      new Set([[inApp?.id, newer?.id, inSite?.id].join()]),
    );
  });

  it("opens a Session with a click, with its whole Session Record, marks it as the open one, and shows it again after a reload", async () => {
    const { address, all, items, playUntil, reload, sessionId, window } = await sessionInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();
    const answered = sessionId();
    const before = items();
    await newSessionIn(window, "app").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(answered);
    const other = sessionIdIn(address());
    await expect.poll(items).toEqual([]);

    await sidebarIn(window)
      .getByRole("link", { name: cutShort(message) })
      .click();

    await expect.element(answerIn(window)).toBeVisible();
    await expect.poll(items).toEqual(before);
    expect(sessionIdIn(address())).toBe(answered);
    expect(rowIn(all, answered)?.open).toBe(true);
    expect(rowIn(all, other)?.open).toBe(false);
    await reload();
    await expect.element(answerIn(window)).toBeVisible();
    await expect.poll(() => rowIn(all, answered)?.open).toBe(true);
    expect(sessionIdIn(address())).toBe(answered);
    expect(items()).toEqual(before);
  });

  it("starts a new Session with its Project's control, opens it and shows it at once as New Session; after its first message the row and the head show the message cut short", async () => {
    const { address, all, host, window } = await sessionInWindow();
    const first = sessionIdIn(address());

    await newSessionIn(window, "app").click();

    await expect.poll(() => sessionIdIn(address())).not.toBe(first);
    const started = sessionIdIn(address());
    expect(rowIn(all, started)).toEqual({ title: text("frame.untitled"), open: true });
    await expect.element(headIn(window)).toHaveTextContent(text("frame.untitled"));
    expect(sidebarOf(all)[0]?.sessions).toEqual([started, first]);
    await setAsRecorded(host, started, window);
    const message = await commands.recordedMessage();
    await sendIn(window, message);

    await expect.poll(() => rowIn(all, started)?.title).toBe(cutShort(message));
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    const [project] = await listOf(host);
    expect(project?.sessions.find((row) => row.id === started)?.title).toBe(cutShort(message));
    expect(rowIn(all, first)?.title).toBe(text("frame.untitled"));
    // The recording holds no title call's answer: the call fails, and nothing says so.
    await commands.advanceClock(host.url, 60_000);
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    expect(rowIn(all, started)?.title).toBe(cutShort(message));
    expect(window.getByRole("alert").query()).toBeNull();
  });

  it("shows a new Session as New Session, then its first message cut short, then the title the Harness made, in the sidebar and above the conversation, without a reload", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: titleCall,
    });
    const started = sessionId();
    expect(rowIn(all, started)?.title).toBe(text("frame.untitled"));
    await expect.element(headIn(window)).toHaveTextContent(text("frame.untitled"));
    const message = await commands.recordedMessage(titleCall);

    await sendIn(window, message);
    await expect.poll(() => rowIn(all, started)?.title).toBe(cutShort(message));
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    await commands.advanceClock(host.url, 2500);

    await expect.poll(() => rowIn(all, started)?.title).toBe(madeTitle);
    await expect.element(headIn(window)).toHaveTextContent(madeTitle);
    await playUntil(turnEnded);
    await expect.element(headIn(window)).toHaveTextContent(madeTitle);
    expect(rowIn(all, started)?.title).toBe(madeTitle);
  });

  it("adds a picked folder's Project and its new Session without a reload, and gives a folder that is already a Project a new Session and no second Project", async () => {
    await startHost();
    const { address, all, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.poll(() => sidebarOf(all).length).toBe(1);

    shell.picks = [site];
    await sidebarIn(window)
      .getByRole("button", { name: text("frame.pickFolder") })
      .click();

    await expect
      .poll(() => sidebarOf(all).map(({ name, sessions }) => [name, sessions.length]))
      .toEqual([
        ["app", 1],
        ["site", 1],
      ]);
    await expect.poll(() => sessionIdIn(address())).toBe(sidebarOf(all)[1]?.sessions[0]);
    await expect.poll(() => rowIn(all, sessionIdIn(address()))?.open).toBe(true);
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    shell.picks = [app];
    await pickFolderIn(window);
    await expect
      .poll(() => sidebarOf(all).map(({ name, sessions }) => [name, sessions.length]))
      .toEqual([
        ["app", 2],
        ["site", 1],
      ]);
    await expect.poll(() => sessionIdIn(address())).toBe(sidebarOf(all)[0]?.sessions[0]);
    await expect.poll(() => rowIn(all, sessionIdIn(address()))?.open).toBe(true);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
  });

  it("says in the main area that a Session can be picked or started when a Project has none open, shows a Session another Client starts without a reload, and the list as the Host holds it once a lost connection is back", async () => {
    const host = await startHost();
    const project = await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { all, window } = openWindow();

    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    expect(sidebarOf(all)).toEqual([{ name: "app", path: app, sessions: [] }]);
    const started = await askHost(host, (client) => client.StartSession({ projectId: project.id }));
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toEqual([started.id]);
    expect(rowIn(all, started.id)).toEqual({ title: text("frame.untitled"), open: false });
    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const meanwhile = await askHost(back, (client) =>
      client.StartSession({ projectId: project.id }),
    );

    await expect
      .poll(() => sidebarOf(all)[0]?.sessions, { timeout: 10_000 })
      .toEqual([meanwhile.id, started.id]);
  });

  it("shows the empty state of a first start, with no sidebar, when the Host has no Project", async () => {
    await startHost();

    const { window } = openWindow();

    await expect.element(window.getByText(text("frame.emptyState.title"))).toBeVisible();
    expect(sidebarIn(window).query()).toBeNull();
  });
});

const rowOfProject = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("list", { name: project }).getByRole("link");

const markOfProject = (
  window: FrameLocator,
  project: string,
  mark:
    | "frame.mark.working"
    | "frame.mark.waitingForUser"
    | "frame.mark.failed"
    | "frame.mark.finishedUnread",
) => rowOfProject(window, project).getByRole("img", { name: text(mark), exact: true });

const marksOf = (all: (selector: string) => ReadonlyArray<Element>) => {
  const marks: Record<string, ReadonlyArray<string | null | undefined>> = {};
  for (const row of all("[data-session]")) {
    const mark = row.querySelector<HTMLElement>("[data-mark]");
    if (mark !== null) {
      marks[row.getAttribute("data-session") ?? ""] = [
        mark.dataset["mark"],
        mark.getAttribute("aria-label"),
        mark.getAttribute("title"),
      ];
    }
  }
  return marks;
};

const twoSessionsInWindow = async (options?: HostOptions) => {
  const opened = await sessionInWindow(options);
  const inApp = opened.sessionId();
  shell.picks = [site];
  await sidebarIn(opened.window)
    .getByRole("button", { name: text("frame.pickFolder") })
    .click();
  await expect.element(openProjectIn(opened.window)).toHaveTextContent("site");
  const inSite = opened.sessionId();
  await setAsRecorded(opened.host, inSite, opened.window, options?.recording ?? undefined);
  return { ...opened, inApp, inSite };
};

const switchTo = async (window: FrameLocator, project: string) => {
  await rowOfProject(window, project).click();
  await expect.element(openProjectIn(window)).toHaveTextContent(project);
};

const textOfAnswer = (items: ReadonlyArray<SessionItem>) => {
  const answer = answerOf(items);
  return answer?.content._tag === "AnswerText" ? answer.content.text : "";
};

const itemIdsOf = (saved: SavedSession | undefined) => saved?.items.map((item) => item.id);

// Each a second after the one before, so that the last has the newest activity.
const startSessionsInTurn = async (host: RunningHost, folders: ReadonlyArray<string>) => {
  const started = [];
  for (const folder of folders) {
    await commands.advanceClock(host.url, 1000);
    started.push(...(await startSessions(host, [folder])));
  }
  return started;
};

describe("the Window at start", () => {
  it("opens the Session with the newest activity when neither its address nor its browser storage names one", async () => {
    const host = await startHost();
    const sessions = await startSessionsInTurn(host, [app, site, app]);

    const { address, window } = openWindow();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(address()).toBe(addressOf(await hostIdOf(host), sessions[2]?.id ?? ""));
  });

  it("opens at a fresh start the Session that was open before, also when another has newer activity; opening another keeps it at once, and the next start opens that one", async () => {
    const host = await startHost();
    const [inApp, inSite] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const restarted = openWindow();

    await expect.element(openProjectIn(restarted.window)).toHaveTextContent("app");
    expect(restarted.address()).toBe(addressOf(hostId, inApp?.id ?? ""));
    await switchTo(restarted.window, "site");
    const again = openWindow();
    await expect.element(openProjectIn(again.window)).toHaveTextContent("site");
    expect(again.address()).toBe(addressOf(hostId, inSite?.id ?? ""));
  });

  it("opens the Session its address names, as after a reload, whatever its browser storage names and though another changed later", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    const named = addressOf(await hostIdOf(host), older?.id ?? "");
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");

    const { address, reload, window } = openWindow(named);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    // A second window of the same Host opens the other Session, which its storage keeps then.
    const beside = openWindow("", 600, { beside: true });
    await expect.element(openProjectIn(beside.window)).toHaveTextContent("app");
    await switchTo(beside.window, "site");
    await reload();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(address()).toBe(named);
  });

  it("passes over a Session its address or its browser storage names that the list does not hold, and opens the next in their order; with no Session at all, none is open", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");
    const unknown = openWindow(addressOf(hostId, "a-session-of-no-list"));
    await expect.element(openProjectIn(unknown.window)).toHaveTextContent("app");
    expect(unknown.address()).toBe(addressOf(hostId, older?.id ?? ""));
    await commands.stopHost(host.url);
    // A Host of the same id whose Data Folder holds other Sessions.
    const other = await startHost();
    const [, latest] = await startSessionsInTurn(other, [app, site]);
    await commands.stopHost(other.url);
    const same = await startHost({
      dataFolder: (await commands.copyDataFolder(other.dataFolder, hostId)).dataFolder,
    });

    const { address, window } = openWindow();

    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(address()).toBe(addressOf(hostId, latest?.id ?? ""));
    await commands.stopHost(same.url);
    // A Host of the same id with a Project and no Session.
    const empty = await startHost();
    await askHost(empty, (client) => client.ProjectForFolder({ folder: app }));
    await commands.stopHost(empty.url);
    await startHost({
      dataFolder: (await commands.copyDataFolder(empty.dataFolder, hostId)).dataFolder,
    });
    const none = openWindow();
    await expect.element(none.window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    expect(none.address()).toBe("");
  });

  it("keeps the open Session filed under its Host: a Host with another id that holds the same Sessions does not use that entry, and does not lose it", async () => {
    const host = await startHost();
    const [older, newer] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");
    await commands.stopHost(host.url);
    const copy = await commands.copyDataFolder(host.dataFolder);
    const other = await startHost({ dataFolder: copy.dataFolder });

    const onOther = openWindow();

    await expect.element(openProjectIn(onOther.window)).toHaveTextContent("site");
    expect(onOther.address()).toBe(addressOf(copy.hostId, newer?.id ?? ""));
    await commands.stopHost(other.url);
    await startHost({ dataFolder: host.dataFolder });
    const back = openWindow();
    await expect.element(openProjectIn(back.window)).toHaveTextContent("app");
    expect(back.address()).toBe(addressOf(hostId, older?.id ?? ""));
  });

  it("opens the Session with the newest activity, and another with a click, when its browser storage can be neither read nor written", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    shell.storageBreaks = true;
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");

    await switchTo(first.window, "app");

    expect(first.address()).toBe(addressOf(await hostIdOf(host), older?.id ?? ""));
    // The page shares the browser storage of the journeys' page, where nothing was kept.
    expect(localStorage.length).toBe(0);
    const again = openWindow();
    await expect.element(openProjectIn(again.window)).toHaveTextContent("site");
  });
});

describe("several Sessions at once", () => {
  it("streams an answer in the open Session while the other's row shows Working; after switching back and forth each shows its whole Session Record, with no item twice and none missing, and a Turn that still runs goes on streaming", async () => {
    const { all, host, inApp, inSite, items, shownAnswer, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);

    await playUntilIn(host, () => inApp)(answerArriving);
    await expect.poll(shownAnswer).not.toBeNull();
    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    expect(marksOf(all)).toEqual({
      [inApp]: ["working", text("frame.mark.working"), text("frame.mark.working")],
      [inSite]: ["working", text("frame.mark.working"), text("frame.mark.working")],
    });

    await switchTo(window, "site");
    const siteMidway = await savedSession(host, inSite);
    await expect.poll(() => items().map((item) => item.id)).toEqual(itemIdsOf(siteMidway));
    expect(answerOf(siteMidway?.items ?? [])?.closing).toBeNull();
    const shownMidway = shownAnswer();
    expect(shownMidway).not.toBeNull();
    await commands.advanceClock(host.url, 800);
    await expect.poll(shownAnswer).not.toBe(shownMidway);

    await switchTo(window, "app");
    await expect
      .poll(() => items().map((item) => item.id))
      .toEqual(itemIdsOf(await savedSession(host, inApp)));
    const finished = await playUntilIn(host, () => inApp)(turnEnded);
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(items().map((item) => item.id)).toEqual(itemIdsOf(finished));
    expect(new Set(items().map((item) => item.id)).size).toBe(items().length);

    await playUntilIn(host, () => inSite)(turnEnded);
    await switchTo(window, "site");
    const siteFinished = await savedSession(host, inSite);
    await expect.poll(() => items().map((item) => item.id)).toEqual(itemIdsOf(siteFinished));
    expect(shownText(shownAnswer())).toBe(visibleText(textOfAnswer(siteFinished?.items ?? [])));
    await expect.poll(() => marksOf(all)).toEqual({});
  });

  it("Stop ends the Turn of the open Session only, and the other row still shows Working", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await switchTo(window, "app");
    await sendIn(window, message);
    // The other Session's Turn starts later and so ends later.
    await commands.advanceClock(host.url, 3000);
    await switchTo(window, "site");
    await sendIn(window, message);
    await switchTo(window, "app");

    await stopButtonIn(window).click();
    const stopped = await playUntilIn(host, () => inApp)(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    expect((await savedSession(host, inSite))?.turns[0]?.end).toBeNull();
    await expect.poll(() => Object.keys(marksOf(all))).toEqual([inSite]);
    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    const finished = await playUntilIn(host, () => inSite)(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    // The other Session's Turn ended while it was not open.
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [inSite]: [
          "finishedUnread",
          text("frame.mark.finishedUnread"),
          text("frame.mark.finishedUnread"),
        ],
      });
  });

  it("shows Waiting for you, and not Working, on the row of a Session that is not open when its Harness Request opens; opening it shows the request card, and the answer reaches the waiting Turn", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow({
      recording: permissionAllowed,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await switchTo(window, "app");

    const waiting = await playUntilIn(host, () => inSite)(requestWaiting);

    await expect.element(markOfProject(window, "site", "frame.mark.waitingForUser")).toBeVisible();
    expect(marksOf(all)).toEqual({
      [inSite]: [
        "waitingForUser",
        text("frame.mark.waitingForUser"),
        text("frame.mark.waitingForUser"),
      ],
    });
    expect(markOfProject(window, "site", "frame.mark.working").query()).toBeNull();
    expect(requestCardIn(window).query()).toBeNull();
    await switchTo(window, "site");
    await expect
      .element(requestCardIn(window))
      .toHaveAttribute("data-request", requestsIn(waiting)[0]?.id ?? "");
    await buttonIn(window, "session.request.allow").click();
    const finished = await playUntilIn(host, () => inSite)(turnEnded);

    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(toolCallIn(finished.items, "Write")?.closing).toBe("completed");
    expect(inApp).not.toBe(inSite);
    await expect.poll(() => marksOf(all)).toEqual({});
  });

  it("keeps what was typed and not sent in each of two Sessions across switching away and back, also when a request card took the message box's place meanwhile", async () => {
    const { host, inApp, window } = await twoSessionsInWindow({ recording: permissionAllowed });
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await messageBoxIn(window).fill("What I keep for app");

    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await playUntilIn(host, () => inApp)(requestWaiting);
    await switchTo(window, "app");
    await expect.element(requestCardIn(window)).toBeVisible();
    expect(messageBoxIn(window).query()).toBeNull();
    await switchTo(window, "site");
    await switchTo(window, "app");
    await buttonIn(window, "session.request.allow").click();

    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await playUntilIn(host, () => inApp)(turnEnded);
    await switchTo(window, "app");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
  });
});

const renamedByHost = async (
  host: RunningHost,
  all: (selector: string) => ReadonlyArray<Element>,
  sessionId: SessionId,
  title: string,
) => {
  await askHost(host, (client) => client.RenameSession({ sessionId, title }));
  await expect.poll(() => rowIn(all, sessionId)?.title).toBe(title);
};

const rowNamed = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("link", { name: title, exact: true });

const titleFieldIn = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("textbox", { name: text("frame.renameField", { session: title }) });

const renameInMenu = async (window: FrameLocator, title: string) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.sessionMenu", { session: title }) })
    .click();
  await window.getByRole("menuitem", { name: text("frame.rename") }).click();
};

const titleAtHost = async (host: RunningHost, sessionId: SessionId) =>
  (await listOf(host)).flatMap(({ sessions }) => sessions).find((row) => row.id === sessionId)
    ?.title;

describe("renaming a Session", () => {
  it("Rename in the row's menu puts the title into an edit field in the row; Enter saves the name, and the sidebar and the head show it once the Host reports it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await renameInMenu(window, "Tea notes");

    const field = titleFieldIn(window, "Tea notes");
    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveValue("Tea notes");
    await userEvent.keyboard("Lighthouse   lens{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Lighthouse lens");
    await expect.element(headIn(window)).toHaveTextContent("Lighthouse lens");
    expect(field.query()).toBeNull();
    await expect.element(rowNamed(window, "Lighthouse lens")).toHaveFocus();
    expect(await titleAtHost(host, sessionId())).toBe("Lighthouse lens");
    expect(window.getByRole("alert").query()).toBeNull();
  });

  it("a double click on the row puts the title into an edit field; Escape and leaving the field drop the edit and keep the old title", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await rowNamed(window, "Tea notes").dblClick();
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Dropped by Escape{Escape}");
    await expect.element(rowNamed(window, "Tea notes")).toHaveFocus();
    expect(titleFieldIn(window, "Tea notes").query()).toBeNull();

    await rowNamed(window, "Tea notes").dblClick();
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Dropped by leaving");
    await messageBoxIn(window).click();

    await expect.element(rowNamed(window, "Tea notes")).toBeVisible();
    expect(titleFieldIn(window, "Tea notes").query()).toBeNull();
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");
  });

  it("refuses an empty name: the old title stays and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await rowNamed(window, "Tea notes").dblClick();
    await titleFieldIn(window, "Tea notes").fill("   ");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    expect(rowIn(all, sessionId())?.title).toBe("Tea notes");
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");

    // A rename the Host takes afterwards ends what the frame said.
    await renameInMenu(window, "Tea notes");
    await titleFieldIn(window, "Tea notes").fill("Tea notes, kept");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Tea notes, kept");
    // The list can tell the Host's new title before the Window has its rename's answer, which
    // is what ends the alert.
    await expect.poll(() => window.getByRole("alert").query()).toBeNull();
  });

  it("leaves a key that an input method takes while it composes to the composing, and saves with the Enter after it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    await rowNamed(window, "Tea notes").dblClick();
    const field = titleFieldIn(window, "Tea notes");
    await field.fill("お茶");

    for (const key of ["Enter", "Escape"]) {
      field
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true }));
    }

    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveValue("お茶");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("お茶");
  });

  it("a rename that does not reach the Host leaves the row as it was, and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await commands.stopHost(host.url);
    await rowNamed(window, "Tea notes").dblClick();
    await titleFieldIn(window, "Tea notes").fill("Never arrives");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    expect(rowIn(all, sessionId())?.title).toBe("Tea notes");
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
  });

  it("renames a Session while its Turn runs, and the answer goes on streaming to its end", async () => {
    const { all, playUntil, sessionId, shownAnswer, window } = await sessionInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await playUntil(answerArriving);
    await expect.poll(shownAnswer).not.toBeNull();

    await renameInMenu(window, cutShort(message));
    await titleFieldIn(window, cutShort(message)).fill("Renamed while working");
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Renamed while working");
    await expect.element(headIn(window)).toHaveTextContent("Renamed while working");
    const midway = shownAnswer();
    const finished = await playUntil(turnEnded);
    await expect.poll(shownAnswer).not.toBe(midway);
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(rowIn(all, sessionId())?.title).toBe("Renamed while working");
  });
});

interface ClipboardTakes {
  api: boolean;
  /** What comes of a text field's copy. */
  field: "writes" | "refuses" | "throws";
}

/**
 * Stands in for the page's clipboard, by the browser's API and by a text field's copy. Tells
 * what was taken and which commands the document was given, and leaves the computer's own
 * clipboard alone.
 */
const clipboardOf = (view: Window | null, takes: ClipboardTakes) => {
  if (view === null) {
    throw new Error("The Window's page is not there.");
  }
  const taken: Array<{ readonly by: "api" | "field"; readonly text: string }> = [];
  const given: Array<string> = [];
  Object.defineProperty(view.navigator.clipboard, "writeText", {
    value: async (written: string) => {
      if (!takes.api) {
        throw new DOMException("Write permission denied.", "NotAllowedError");
      }
      taken.push({ by: "api", text: written });
    },
  });
  Object.defineProperty(view.document, "execCommand", {
    value: (command: string) => {
      given.push(command);
      if (takes.field === "throws") {
        throw new TypeError("No copying here.");
      }
      const field = view.document.activeElement;
      if (
        command !== "copy" ||
        takes.field === "refuses" ||
        field === null ||
        !("value" in field)
      ) {
        return false;
      }
      taken.push({ by: "field", text: String(field.value) });
      return true;
    },
  });
  return { taken, given };
};

const menuControlIn = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.sessionMenu", { session: title }) });

const copyIdInMenu = async (window: FrameLocator, title: string) => {
  await menuControlIn(window, title).click();
  await window.getByRole("menuitem", { name: text("frame.copySessionId") }).click();
};

const idLinkedFrom = (row: Locator) =>
  sessionIdIn(new URL(row.element().getAttribute("href") ?? "", location.href).search);

// In the Shell's Window the API refuses: `refuseRequests` in programs/shell/src/safety.ts.
const waysToCopy = [
  { by: "api", takes: { api: true, field: "refuses" } },
  { by: "field", takes: { api: false, field: "writes" } },
] as const;

describe("copying a Session's ID", () => {
  it("stands in the row's menu between Rename and Delete", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await menuControlIn(window, "Tea notes").click();

    await expect
      .poll(() =>
        window
          .getByRole("menuitem")
          .elements()
          .map((entry) => entry.textContent),
      )
      .toEqual([text("frame.rename"), text("frame.copySessionId"), text("frame.delete")]);
  });

  it.each(waysToCopy)(
    "hands the clipboard, by its $by, exactly the id the row's link names, closes the menu, returns the focus to the menu's control and shows no notice",
    async ({ by, takes }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { taken } = clipboardOf(view(), takes);

      await copyIdInMenu(window, "Tea notes");

      await expect
        .poll(() => taken)
        .toEqual([{ by, text: idLinkedFrom(rowNamed(window, "Tea notes")) }]);
      expect(taken[0]?.text).toBe(sessionId());
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
      await expect.poll(() => window.getByRole("alert").query()).toBeNull();
      await expect.poll(() => window.getByRole("status").query()).toBeNull();
    },
  );

  it.each(waysToCopy.flatMap((way) => ["{Enter}", " "].map((key) => ({ ...way, key }))))(
    "is reached with the arrow keys and chosen with '$key', by the clipboard's $by, and the focus is back on the menu's control",
    async ({ by, key, takes }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { taken } = clipboardOf(view(), takes);
      const entry = window.getByRole("menuitem", { name: text("frame.copySessionId") });

      menuControlIn(window, "Tea notes").element().focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(window.getByRole("menuitem", { name: text("frame.rename") }))
        .toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(entry).toHaveFocus();
      await userEvent.keyboard(key);

      await expect.poll(() => taken).toEqual([{ by, text: sessionId() }]);
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
    },
  );

  it("copies the id of a Session that is not open while its Turn runs, leaves the open one open and asks the Host nothing", async () => {
    const { address, all, host, inApp, inSite, view, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(answerArriving);
    await renamedByHost(host, all, inSite, "Working in site");
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");
    await expect.poll(() => rowIn(all, inApp)?.open).toBe(true);
    const { taken } = clipboardOf(view(), { api: false, field: "writes" });
    const askedBefore = shell.requests.length;

    await copyIdInMenu(window, "Working in site");

    await expect.poll(() => taken).toEqual([{ by: "field", text: inSite }]);
    await expect.poll(() => window.getByRole("menu").query()).toBeNull();
    await expect.element(menuControlIn(window, "Working in site")).toHaveFocus();
    await expect.poll(() => sessionIdIn(address())).toBe(inApp);
    await expect.poll(() => rowIn(all, inApp)?.open).toBe(true);
    await expect.poll(() => rowIn(all, inSite)?.open).toBe(false);
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");
    await renameInMenu(window, "Working in site");
    await titleFieldIn(window, "Working in site").fill("Renamed after the copy");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, inSite)?.title).toBe("Renamed after the copy");
    expect(shell.requests.slice(askedBefore)).toEqual(["RenameSession"]);
  });

  it.each([{ field: "refuses" }, { field: "throws" }] as const)(
    "says that the id was not copied when the API refuses and the text field's copy $field, each time until it is dismissed",
    async ({ field }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { given, taken } = clipboardOf(view(), { api: false, field });
      const alert = window.getByRole("alert");
      const fieldsBefore = all("textarea").length;

      for (const time of ["first", "second"]) {
        await copyIdInMenu(window, "Tea notes");
        await expect.element(alert, { message: time }).toHaveTextContent(text("problem.notCopied"));
        await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
        await expect.poll(() => all("textarea").length).toBe(fieldsBefore);
        await alert.getByRole("button", { name: text("frame.dismiss") }).click();
        await expect.poll(() => alert.query()).toBeNull();
      }
      expect(given).toEqual(["copy", "copy"]);
      expect(taken).toEqual([]);
    },
  );

  it("leaves an alert standing when a copy works after it, of a copy that failed as of a refused rename, until it is dismissed", async () => {
    const { all, host, sessionId, view, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    const takes: ClipboardTakes = { api: false, field: "refuses" };
    const { taken } = clipboardOf(view(), takes);
    const alert = window.getByRole("alert");
    const copyWorks = async (times: number) => {
      takes.field = "writes";
      await copyIdInMenu(window, "Tea notes");
      await expect.poll(() => taken.length).toBe(times);
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
    };
    const dismiss = async () => {
      await alert.getByRole("button", { name: text("frame.dismiss") }).click();
      await expect.poll(() => alert.query()).toBeNull();
    };

    await copyIdInMenu(window, "Tea notes");
    await expect.element(alert).toHaveTextContent(text("problem.notCopied"));
    await copyWorks(1);
    await expect.element(alert).toHaveTextContent(text("problem.notCopied"));
    await dismiss();

    await renameInMenu(window, "Tea notes");
    await titleFieldIn(window, "Tea notes").fill("   ");
    await userEvent.keyboard("{Enter}");
    await expect.element(alert).toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    await copyWorks(2);
    await expect.element(alert).toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    await dismiss();
  });
});

const deleteInMenu = async (window: FrameLocator, title: string) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.sessionMenu", { session: title }) })
    .click();
  await window.getByRole("menuitem", { name: text("frame.delete") }).click();
  const question = window.getByRole("alertdialog", {
    name: text("frame.deleteQuestion", { session: title }),
  });
  await expect.element(question).toBeVisible();
  return question;
};

const confirmDelete = (question: ReturnType<FrameLocator["getByRole"]>) =>
  question.getByRole("button", { name: text("frame.deleteConfirm") }).click();

const hostHolds = async (host: RunningHost, sessionId: string) =>
  (await listOf(host)).some(({ sessions }) => sessions.some((row) => row.id === sessionId));

/**
 * Moves the Host's clock in steps of 100 ms until the sidebar shows the Session's row no
 * more, as when its delete waits for its Turn to stop.
 */
const untilRowGone = async (
  host: RunningHost,
  all: (selector: string) => ReadonlyArray<Element>,
  sessionId: string,
) => {
  for (let step = 0; rowIn(all, sessionId) !== undefined; step += 1) {
    if (step === 600) {
      throw new Error(`The row of ${sessionId} was still there after a minute on the clock.`);
    }
    await commands.advanceClock(host.url, 100);
    await askHost(host, (client) => client.DescribeHost());
  }
};

const noSessionOpenIn = (window: FrameLocator) =>
  window.getByRole("main", { name: text("frame.mainArea") }).getByText(text("frame.noSessionOpen"));

describe("deleting a Session", () => {
  it("Delete in the row's menu asks first, with the Session's title, that it is removed from DM Bench for good and that the Harness's own conversation files stay, by the Harness's name; Cancel has the focus, and Cancel and Escape change nothing", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    const { name } = await harnessOf(host);

    const question = await deleteInMenu(window, "Tea notes");

    await expect.element(question.getByText(text("frame.deleteForGood"))).toBeVisible();
    await expect
      .element(question.getByText(text("frame.deleteHarnessFilesStay", { harness: name })))
      .toBeVisible();
    const cancel = question.getByRole("button", { name: text("frame.deleteCancel") });
    await expect.element(cancel).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => question.query()).toBeNull();
    await deleteInMenu(window, "Tea notes");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => question.query()).toBeNull();
    expect(rowIn(all, sessionId())).toEqual({ title: "Tea notes", open: true });
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await hostHolds(host, sessionId())).toBe(true);
  });

  it("Delete removes the open Session's row and opens the Session of the same Project with the newest activity, not a newer one of another Project; after a reload it is still gone", async () => {
    const { address, all, host, reload, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();
    const [first, second, inSite] = await askHost(host, (client) =>
      Effect.gen(function* () {
        const inApp = yield* client.ProjectForFolder({ folder: app });
        const inOther = yield* client.ProjectForFolder({ folder: site });
        return [
          yield* client.StartSession({ projectId: inApp.id }),
          yield* client.StartSession({ projectId: inApp.id }),
          yield* client.StartSession({ projectId: inOther.id }),
        ];
      }),
    );
    if (first === undefined || second === undefined || inSite === undefined) {
      throw new Error("The Host started no Sessions.");
    }
    await renamedByHost(host, all, first.id, "First in app");
    await renamedByHost(host, all, second.id, "Second in app");
    await renamedByHost(host, all, deleted, "To be deleted");
    await expect
      .poll(() => sidebarOf(all).map((listed) => listed.sessions))
      .toEqual([[second.id, first.id, deleted], [inSite.id]]);

    await confirmDelete(await deleteInMenu(window, "To be deleted"));

    await expect.poll(() => rowIn(all, deleted)).toBeUndefined();
    await expect.poll(() => sessionIdIn(address())).toBe(second.id);
    await expect.element(headIn(window)).toHaveTextContent("Second in app");
    expect(rowIn(all, second.id)?.open).toBe(true);
    expect(sidebarOf(all).map((listed) => listed.sessions)).toEqual([
      [second.id, first.id],
      [inSite.id],
    ]);
    expect(await hostHolds(host, deleted)).toBe(false);
    await reload();
    await expect.element(headIn(window)).toHaveTextContent("Second in app");
    await expect.poll(() => sidebarOf(all).flatMap((listed) => listed.sessions)).toHaveLength(3);
    expect(rowIn(all, deleted)).toBeUndefined();
    expect(window.getByRole("alert").query()).toBeNull();
  });

  it("deleting the last Session of a Project leaves the Project in the sidebar with no Session open, the main area says so, and a new Session can be started in it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();

    await confirmDelete(await deleteInMenu(window, text("frame.untitled")));

    await expect.element(noSessionOpenIn(window)).toBeVisible();
    expect(sidebarOf(all)).toEqual([{ name: "app", path: app, sessions: [] }]);
    expect(messageBoxIn(window).query()).toBeNull();
    expect(await hostHolds(host, deleted)).toBe(false);
    await newSessionIn(window, "app").click();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toHaveLength(1);
    expect(sidebarOf(all)[0]?.sessions).not.toContain(deleted);
  });

  it("deletes a Session whose Turn runs, and the other Session's Turn goes on to its end", async () => {
    const { all, host, inApp, inSite, shownAnswer, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    await playUntilIn(host, () => inSite)(answerArriving);
    await renamedByHost(host, all, inSite, "Working in site");
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");

    await confirmDelete(await deleteInMenu(window, "Working in site"));
    await untilRowGone(host, all, inSite);

    expect(rowIn(all, inApp)?.open).toBe(true);
    const finished = await playUntilIn(host, () => inApp)(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(await hostHolds(host, inSite)).toBe(false);
    expect(sidebarOf(all)).toEqual([
      { name: "app", path: app, sessions: [inApp] },
      { name: "site", path: site, sessions: [] },
    ]);
  });

  it("closes a Session that another Client deletes while it is open here without a notice, and opens the next Session of its Project", async () => {
    const { address, all, host, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();
    const [project] = await listOf(host);
    if (project === undefined) {
      throw new Error("The Host has no Project for app.");
    }
    const next = await askHost(host, (client) =>
      client.StartSession({ projectId: project.project.id }),
    );
    await renamedByHost(host, all, next.id, "The next one");
    setInFront(false);

    await askHost(host, (client) => client.DeleteSession({ sessionId: deleted }));

    await expect.poll(() => sessionIdIn(address())).toBe(next.id);
    await expect.element(headIn(window)).toHaveTextContent("The next one");
    expect(rowIn(all, deleted)).toBeUndefined();
    expect(window.getByRole("alert").query()).toBeNull();
    expect(window.getByRole("alertdialog").query()).toBeNull();
    expect(shell.notifications).toEqual([]);
  });

  it("does not open a Session that another Client deleted while the click on it waited its turn behind the folder picker", async () => {
    const { address, all, host, sessionId, window } = await sessionInWindow();
    const kept = sessionId();
    const [project] = await listOf(host);
    if (project === undefined) {
      throw new Error("The Host has no Project for app.");
    }
    const doomed = await askHost(host, (client) =>
      client.StartSession({ projectId: project.project.id }),
    );
    await renamedByHost(host, all, doomed.id, "Soon deleted");
    await renamedByHost(host, all, kept, "Kept open");
    const picker = Promise.withResolvers<void>();
    shell.picking = picker.promise;
    await pickFolderIn(window);
    await expect
      .element(sidebarIn(window).getByRole("button", { name: text("frame.pickFolder") }))
      .toBeDisabled();

    await rowNamed(window, "Soon deleted").click();
    await askHost(host, (client) => client.DeleteSession({ sessionId: doomed.id }));
    await expect.poll(() => rowIn(all, doomed.id)).toBeUndefined();
    picker.resolve();

    // A second pick, which waits its turn behind the click, tells when the click was taken.
    const pickButton = sidebarIn(window).getByRole("button", { name: text("frame.pickFolder") });
    await expect.element(pickButton).toBeEnabled();
    const askedBefore = shell.pickerAsked;
    await pickButton.click();
    await expect.poll(() => shell.pickerAsked).toBe(askedBefore + 1);
    await expect.element(pickButton).toBeEnabled();
    expect(sessionIdIn(address())).toBe(kept);
    await expect.element(headIn(window)).toHaveTextContent("Kept open");
    expect(rowIn(all, kept)?.open).toBe(true);
  });

  it("a delete that does not reach the Host leaves the row as it was, and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await commands.stopHost(host.url);
    await confirmDelete(await deleteInMenu(window, "Tea notes"));

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    expect(rowIn(all, sessionId())).toEqual({ title: "Tea notes", open: true });
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
  });
});

const seenAfterEnd = async (host: RunningHost, sessionId: SessionId) => {
  const row = (await listOf(host))
    .flatMap((project) => project.sessions)
    .find((candidate) => candidate.id === sessionId);
  return (
    row?.turnEnd !== null &&
    row?.turnEnd !== undefined &&
    row.lastSeen !== null &&
    DateTime.toEpochMillis(row.lastSeen) >= DateTime.toEpochMillis(row.turnEnd.at)
  );
};

const shownMark = (mark: "failed" | "finishedUnread") => {
  const said = text(mark === "failed" ? "frame.mark.failed" : "frame.mark.finishedUnread");
  return [mark, said, said];
};

describe("the marks finished and unread and failed", () => {
  it("marks the row of a Session that is not open Finished and unread when its Turn ends; opening it in a Window that is in front removes the mark, which stays gone after a reload and after the Host was stopped and started again", async () => {
    const { all, host, inSite, reload, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");

    await playUntilIn(host, () => inSite)(turnEnded);

    await expect.element(markOfProject(window, "site", "frame.mark.finishedUnread")).toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("finishedUnread") });
    expect(await seenAfterEnd(host, inSite)).toBe(false);
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, inSite)).toBe(true);
    // Not in front after the reload, so that only the Host's date keeps the mark away.
    setInFront(false);
    await reload();
    await expect.poll(() => sidebarOf(all).flatMap((project) => project.sessions)).toHaveLength(2);
    expect(marksOf(all)).toEqual({});
    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const [inAppProject] = await listOf(back);
    if (inAppProject === undefined) {
      throw new Error("The Host lost the Project for app.");
    }
    const meanwhile = await askHost(back, (client) =>
      client.StartSession({ projectId: inAppProject.project.id }),
    );
    await expect
      .poll(() => sidebarOf(all).flatMap((listed) => listed.sessions), { timeout: 10_000 })
      .toContain(meanwhile.id);
    expect(marksOf(all)).toEqual({});
  });

  it("marks the open Session's row when its Turn ends while the Window is not in front, and the mark goes when the Window comes to the front", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    setInFront(false);

    await playUntil(turnEnded);

    await expect.poll(() => marksOf(all)).toEqual({ [sessionId()]: shownMark("finishedUnread") });
    expect(await seenAfterEnd(host, sessionId())).toBe(false);
    setInFront(true);
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, sessionId())).toBe(true);
  });

  it("leaves no mark when a Turn ends in the open Session while the Window is in front", async () => {
    const { all, host, playUntil, sessionId, watchMarks, window } = await sessionInWindow();
    const shown = watchMarks();
    await sendIn(window, await commands.recordedMessage());

    await playUntil(turnEnded);

    await expect.poll(() => seenAfterEnd(host, sessionId())).toBe(true);
    await expect.poll(() => marksOf(all)).toEqual({});
    expect([...shown]).toEqual(["working"]);
  });

  it("marks the row of a Session that is not open Failed when its Turn failed, and the mark goes once the Session was seen", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow({ recording: "failing-turn" });
    await sendIn(window, await commands.recordedMessage("failing-turn"));
    await switchTo(window, "app");

    const failed = await playUntilIn(host, () => inSite)(turnEnded);

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("failed") });
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, inSite)).toBe(true);
  });

  it("shows Failed on the row of a Session whose Turn the Host's stop cut, once the Host was started again, until the Session was seen", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(answerArriving);

    await commands.stopHost(host.url);
    // The Host starts again a minute later.
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 60_000,
    });

    await expect
      .element(markOfProject(window, "site", "frame.mark.failed"), { timeout: 10_000 })
      .toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("failed") });
    expect((await savedSession(back, inSite))?.turns[0]?.end?.reason).toBe("hostStopped");
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(back, inSite)).toBe(true);
  });

  it("leaves no mark after a Stop, also when the Session was not open when its stopped Turn ended", async () => {
    const { all, host, inSite, watchMarks, window } = await twoSessionsInWindow({
      recording: stoppedTurn,
    });
    const [task = ""] = await commands.recordedMessages(stoppedTurn);
    await sendIn(window, task);
    await playUntilIn(host, () => inSite)(answerArriving);
    await stopButtonIn(window).click();
    await switchTo(window, "app");
    const shown = watchMarks();

    const stopped = await playUntilIn(host, () => inSite)(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.poll(() => marksOf(all)).toEqual({});
    expect(await seenAfterEnd(host, inSite)).toBe(false);
    expect([...shown].filter((mark) => mark !== "working")).toEqual([]);
  });

  it("shows the first mark that applies: Working, and not Failed, while a new Turn runs in a Session whose failed Turn was not seen, and Failed again once that Turn failed too", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow({ recording: "failing-turn" });
    const message = await commands.recordedMessage("failing-turn");
    await sendIn(window, message);
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(turnEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();

    await askHost(host, (client) =>
      client.SendMessage({
        sessionId: inSite,
        itemId: SessionItemId.make(crypto.randomUUID()),
        text: message,
      }),
    );

    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    expect(markOfProject(window, "site", "frame.mark.failed").query()).toBeNull();
    expect(marksOf(all)).toEqual({
      [inSite]: ["working", text("frame.mark.working"), text("frame.mark.working")],
    });
    await playUntilIn(host, () => inSite)(allTurnsEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();
  });
});

// The notifications the page asked for, without their tags, which only the page reads.
const notificationsAsked = () => shell.notifications.map(({ body, title }) => ({ title, body }));

const notificationOf = async (
  host: RunningHost,
  sessionId: SessionId,
  what: "notification.finished" | "notification.failed" | "notification.waitingForUser",
  project: string,
) => ({ title: await titleAtHost(host, sessionId), body: text(what, { project }) });

/**
 * A Turn the Window sees while no Session of it is open, and whose notification comes after
 * every one asked for before.
 */
const turnElsewhere = async (
  host: RunningHost,
  folder: string,
  until: (saved: SavedSession) => boolean = turnEnded,
) => {
  const [started] = await startSessions(host, [folder]);
  if (started === undefined) {
    throw new Error("The Host started no Session.");
  }
  const settings = await commands.recordedSettings();
  await askHost(host, (client) =>
    client.ChangeSessionSettings({ sessionId: started.id, ...settings }),
  );
  const message = await commands.recordedMessage();
  await askHost(host, (client) =>
    client.SendMessage({
      sessionId: started.id,
      itemId: SessionItemId.make(crypto.randomUUID()),
      text: message,
    }),
  );
  await playUntilIn(host, () => started.id)(until);
  return started.id;
};

describe("system notifications", () => {
  it("asks the Shell's channel for one notification when a Turn of a Session that is not open completes while the Window is not in front: the Session's title, and that it finished in the Project's folder; a click on it opens that Session", async () => {
    const { address, host, inSite, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    setInFront(false);

    await playUntilIn(host, () => inSite)(turnEnded);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, inSite, "notification.finished", "site")]);
    const [asked] = shell.notifications;
    if (asked === undefined) {
      throw new Error("The page asked for no notification.");
    }
    clickNotification(asked);
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(sessionIdIn(address())).toBe(inSite);
    expect(shell.notifications).toHaveLength(1);
  });

  it("asks for one that says the Turn failed when the open Session's Turn fails while the Window is not in front", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: "failing-turn",
    });
    await sendIn(window, await commands.recordedMessage("failing-turn"));
    setInFront(false);

    const failed = await playUntil(turnEnded);

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.failed", "app")]);
  });

  it("asks for one when a Turn that goes on after a restart completes while the Window is not in front, and for none for the one that was cut", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
    await sendIn(window, await commands.recordedMessage(continuedTurn));
    await playUntil(itsCommandRuns);
    setInFront(false);

    await commands.stopHostMovingClock(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      recording: continuedTurn,
      clockAt: 60_000,
    });
    await expect
      .element(regionIn(window).getByText(text("session.turn.cut")), { timeout: 10_000 })
      .toBeVisible();
    await playUntilIn(back, sessionId)((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect
      .poll(notificationsAsked, { timeout: 10_000 })
      .toEqual([await notificationOf(back, sessionId(), "notification.finished", "app")]);
  });

  it("asks for one for each Harness Request that becomes the oldest open one, saying that the Session waits for the user's answer, and never twice for the same request", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: subagentRequests,
    });
    setInFront(false);
    await sendIn(window, await commands.recordedMessage(subagentRequests));
    await playUntil(
      (saved) => requestsIn(saved).filter((item) => item.closing === null).length === 2,
    );
    const waiting = await notificationOf(host, sessionId(), "notification.waitingForUser", "app");
    await expect.poll(notificationsAsked).toEqual([waiting]);

    // The row changes while the same request is the oldest one open.
    await renamedByHost(host, all, sessionId(), "Two files");
    await buttonIn(window, "session.request.allow").click();
    await expect.poll(notificationsAsked).toEqual([waiting, { ...waiting, title: "Two files" }]);
    await buttonIn(window, "session.request.allow").click();
    await playUntil(turnEnded);

    await expect
      .poll(notificationsAsked)
      .toEqual([
        waiting,
        { ...waiting, title: "Two files" },
        await notificationOf(host, sessionId(), "notification.finished", "app"),
      ]);
  });

  it("asks for one while no Session is open, and a click on it opens that Session", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { address, window } = openWindow();
    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    setInFront(false);

    const ended = await turnElsewhere(host, app);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, ended, "notification.finished", "app")]);
    const [asked] = shell.notifications;
    if (asked === undefined) {
      throw new Error("The page asked for no notification.");
    }
    clickNotification(asked);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(sessionIdIn(address())).toBe(ended);
  });

  it("asks for nothing while the Window is visible and in front, whichever Session it shows", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);

    await playUntilIn(host, () => inSite)(turnEnded);
    await playUntilIn(host, () => inApp)(turnEnded);
    await expect.poll(() => marksOf(all)).toEqual({ [inSite]: shownMark("finishedUnread") });
    setInFront(false);
    const ended = await turnElsewhere(host, site);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, ended, "notification.finished", "site")]);
  });

  it("asks for nothing that waited while the Shell was still showing another, once the Window has come to the front", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    setInFront(false);
    const held = Promise.withResolvers<void>();
    shell.showing = held.promise;

    await playUntilIn(host, () => inSite)(turnEnded);
    const first = await notificationOf(host, inSite, "notification.finished", "site");
    await expect.poll(notificationsAsked).toEqual([first]);
    await playUntilIn(host, () => inApp)(turnEnded);
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [inSite]: shownMark("finishedUnread"),
        [inApp]: shownMark("finishedUnread"),
      });
    setInFront(true);
    // The page has taken that the Window is in front once it tells the Host that it saw the
    // open Session; then the Shell answers, and the page takes the waiting notification while
    // a round trip to the Host goes on.
    await expect.poll(() => seenAfterEnd(host, inApp)).toBe(true);
    shell.showing = Promise.resolve();
    held.resolve();
    await hostIdOf(host);
    setInFront(false);
    const ended = await turnElsewhere(host, app);

    await expect
      .poll(notificationsAsked)
      .toEqual([first, await notificationOf(host, ended, "notification.finished", "app")]);
  });

  it("asks for nothing for a Turn the user stopped", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: stoppedTurn,
    });
    const [task = "", next = ""] = await commands.recordedMessages(stoppedTurn);
    setInFront(false);
    await sendIn(window, task);
    await playUntil(answerArriving);

    await stopButtonIn(window).click();
    const stopped = await playUntil(turnEnded);
    await sendIn(window, next);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.finished", "app")]);
  });

  it("asks for nothing for a list that arrives whole: at connect, and after a lost connection for a Turn DM Bench's stop cut and one that ended meanwhile", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    const endedBefore = await turnElsewhere(host, app);
    setInFront(false);
    const { all, window } = openWindow();
    await expect.element(rowOfProject(window, "app")).toBeVisible();
    const cut = await turnElsewhere(host, site, answerArriving);

    await commands.stopHost(host.url);
    // Meanwhile, on a port the Window does not know, another Client sees a Turn to its end.
    const meanwhile = await commands.startHost({ dataFolder: host.dataFolder, clockAt: 60_000 });
    const endedMeanwhile = await turnElsewhere(meanwhile, app);
    await commands.stopHost(meanwhile.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 120_000,
    });
    await expect
      .poll(() => sidebarOf(all).flatMap((project) => project.sessions), { timeout: 10_000 })
      .toContain(endedMeanwhile);
    const ended = await turnElsewhere(back, site);

    expect((await savedSession(back, cut))?.turns[0]?.end?.reason).toBe("hostStopped");
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [endedBefore]: shownMark("finishedUnread"),
        [cut]: shownMark("failed"),
        [endedMeanwhile]: shownMark("finishedUnread"),
        [ended]: shownMark("finishedUnread"),
      });
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(back, ended, "notification.finished", "site")]);
  });
});

const settingsPageIn = (
  window: FrameLocator,
  title: "frame.settings" | "frame.projectSettings" = "frame.settings",
) => window.getByRole("main", { name: text(title) });

const openSettingsIn = async (window: FrameLocator) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.settings") })
    .click();
  await expect.element(settingsPageIn(window)).toBeVisible();
};

const closeSettingsIn = async (window: FrameLocator) => {
  await window.getByRole("button", { name: text("settings.close") }).click();
  await expect.element(window.getByRole("main", { name: text("frame.mainArea") })).toBeVisible();
};

const notificationsSwitchIn = (window: FrameLocator) =>
  settingsPageIn(window).getByRole("switch", { name: text("settings.notifications") });

const notificationsAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.notifications : undefined;
};

const switchedByHost = (host: RunningHost, notifications: boolean) =>
  askHost(host, (client) => client.ChangeBenchSettings({ notifications }));

const expectSwitchShows = async (window: FrameLocator, on: boolean) => {
  const shown = notificationsSwitchIn(window);
  if (on) {
    await expect.element(shown).toBeChecked();
  } else {
    await expect.element(shown).not.toBeChecked();
  }
  await expect.element(shown).toHaveAccessibleDescription(text("settings.notifications.about"));
};

const switchNotificationsIn = async (window: FrameLocator, on: boolean) => {
  await openSettingsIn(window);
  await notificationsSwitchIn(window).click();
  await expectSwitchShows(window, on);
  await closeSettingsIn(window);
};

describe("the switch for notifications", () => {
  it("sits on the Settings page, on at first; it shows what the Host reports, also from another Client, and what was set after a reload and after the Host was stopped and started again", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();

    await openSettingsIn(window);
    await expectSwitchShows(window, true);
    await notificationsSwitchIn(window).click();
    await expectSwitchShows(window, false);
    expect(await notificationsAtHost(host)).toBe(false);
    expect(shell.benchChanges).toEqual([{ notifications: false }]);
    await switchedByHost(host, true);
    await expectSwitchShows(window, true);
    await switchedByHost(host, false);
    await expectSwitchShows(window, false);
    await reload();
    await openSettingsIn(window);
    await expectSwitchShows(window, false);

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    await reload();
    await openSettingsIn(window);
    await expectSwitchShows(window, false);
    expect(await notificationsAtHost(back)).toBe(false);
    // The Window follows the Host it reconnected to.
    await commands.stopHost(back.url);
    const again = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    await switchedByHost(again, true);
    await expect.element(notificationsSwitchIn(window), { timeout: 10_000 }).toBeChecked();
    await expectSwitchShows(window, true);
  });

  it("while off, asks the Shell's channel for no notification when a Turn ends or a Harness Request opens while the Window is not in front, and the marks still show; switched on again, the next ones are asked for", async () => {
    const { host, inApp, inSite, window } = await twoSessionsInWindow({
      recording: permissionAllowed,
    });
    const message = await commands.recordedMessage(permissionAllowed);
    await switchNotificationsIn(window, false);
    await sendIn(window, message);
    await switchTo(window, "app");
    setInFront(false);

    const waiting = await playUntilIn(host, () => inSite)(requestWaiting);
    await expect.element(markOfProject(window, "site", "frame.mark.waitingForUser")).toBeVisible();
    await askHost(host, (client) =>
      client.AnswerRequest({
        sessionId: inSite,
        itemId: requestsIn(waiting)[0]?.id ?? SessionItemId.make(""),
        answer: new Allow(),
      }),
    );
    const finished = await playUntilIn(host, () => inSite)(turnEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.finishedUnread")).toBeVisible();
    expect(finished.turns[0]?.end?.reason).toBe("completed");

    await switchNotificationsIn(window, true);
    await sendIn(window, message);
    await playUntilIn(host, () => inApp)(requestWaiting);
    await buttonIn(window, "session.request.allow").click();
    await playUntilIn(host, () => inApp)(turnEnded);

    // Had the page asked for one while the switch was off, it would stand first.
    await expect
      .poll(notificationsAsked)
      .toEqual([
        await notificationOf(host, inApp, "notification.waitingForUser", "app"),
        await notificationOf(host, inApp, "notification.finished", "app"),
      ]);
  });

  it("asks for nothing that waited while the Shell was still showing another and notifications were switched off, also once they are on again", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    setInFront(false);
    const held = Promise.withResolvers<void>();
    shell.showing = held.promise;

    await playUntilIn(host, () => inSite)(turnEnded);
    const first = await notificationOf(host, inSite, "notification.finished", "site");
    await expect.poll(notificationsAsked).toEqual([first]);
    await playUntilIn(host, () => inApp)(turnEnded);
    // The list's later change shows only after the page asked for the one of the Turn's end.
    await renamedByHost(host, all, inApp, "After the end");
    await switchNotificationsIn(window, false);
    await switchNotificationsIn(window, true);
    shell.showing = Promise.resolve();
    held.resolve();
    const ended = await turnElsewhere(host, app);

    // Had the page shown the one that waited, it would stand before the last.
    await expect
      .poll(notificationsAsked)
      .toEqual([first, await notificationOf(host, ended, "notification.finished", "app")]);
  });

  it("while off, asks for none when a Turn fails, and the mark Failed still shows; on again, the next failed Turn asks for one", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: "failing-turn",
    });
    const message = await commands.recordedMessage("failing-turn");
    await switchNotificationsIn(window, false);
    setInFront(false);

    await sendIn(window, message);
    const failed = await playUntil(turnEnded);
    await expect.element(markOfProject(window, "app", "frame.mark.failed")).toBeVisible();
    await switchNotificationsIn(window, true);
    await sendIn(window, message);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.failed", "app")]);
  });

  it("asks for none after a lost connection when another Client switched notifications off meanwhile, and the switch shows them off", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { window } = openWindow();
    await openSettingsIn(window);
    await expectSwitchShows(window, true);
    setInFront(false);

    await commands.stopHost(host.url);
    // Meanwhile, on a port the Window does not know, another Client switches them off.
    const meanwhile = await commands.startHost({ dataFolder: host.dataFolder, clockAt: 60_000 });
    await switchedByHost(meanwhile, false);
    await commands.stopHost(meanwhile.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 120_000,
    });
    await expect.element(notificationsSwitchIn(window), { timeout: 10_000 }).not.toBeChecked();
    await turnElsewhere(back, app);
    await switchedByHost(back, true);
    await expectSwitchShows(window, true);
    const ended = await turnElsewhere(back, site);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(back, ended, "notification.finished", "site")]);
  });

  it("a change that does not reach the Host leaves the switch as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openSettingsIn(window);
    await expectSwitchShows(window, true);

    await commands.stopHost(host.url);
    await notificationsSwitchIn(window).click();

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    await expectSwitchShows(window, true);
  });
});

const projectTrustSwitchIn = (
  window: FrameLocator,
  title: "frame.settings" | "frame.projectSettings" = "frame.settings",
) => settingsPageIn(window, title).getByRole("switch", { name: text("settings.projectTrust") });

const projectMenuIn = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.projectMenu", { project }) });

const openProjectSettingsIn = async (window: FrameLocator, project: string) => {
  await projectMenuIn(window, project).click();
  await window
    .getByRole("menu", { name: text("frame.projectMenu", { project }) })
    .getByRole("menuitem", { name: text("frame.projectSettings") })
    .click();
  await expect.element(settingsPageIn(window, "frame.projectSettings")).toBeVisible();
};

const projectTrustAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.projectTrust : undefined;
};

const projectsTrustAtHost = async (host: RunningHost) =>
  (await listOf(host)).map(({ project }) => [project.folder, project.projectTrust]);

const projectIdOf = async (host: RunningHost, folder: string) =>
  (await askHost(host, (client) => client.ProjectForFolder({ folder }))).id;

const expectOn = async (shown: Locator, on: boolean) => {
  if (on) {
    await expect.element(shown).toBeChecked();
  } else {
    await expect.element(shown).not.toBeChecked();
  }
};

const idleTimeIn = (window: FrameLocator) =>
  settingsPageIn(window).getByRole("combobox", { name: text("settings.idleTime") });

const idleTimeTexts = [
  "settings.idleTime.15",
  "settings.idleTime.30",
  "settings.idleTime.60",
  "settings.idleTime.120",
  "settings.idleTime.240",
  "settings.idleTime.480",
  "settings.idleTime.1440",
  "settings.idleTime.never",
] as const;

const idleTimeAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.idleTime : undefined;
};

describe("the Settings page", () => {
  it("opens with the gear at the foot of the sidebar in the main area, beside the sidebar; its own control leaves it, and so does a click on a Session, the open one too; the foot holds no switch, and a reload does not keep it open", async () => {
    const host = await startHost();
    const [first] = await startSessions(host, [app, site]);
    const { address, reload, window } = openWindow(
      addressOf(await hostIdOf(host), first?.id ?? ""),
    );
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.poll(() => sidebarIn(window).getByRole("switch").query()).toBeNull();

    await openSettingsIn(window);
    await expect.element(sidebarIn(window)).toBeVisible();
    await expect.poll(() => messageBoxIn(window).query()).toBeNull();
    await expect.element(notificationsSwitchIn(window)).toBeVisible();
    await expect
      .element(projectTrustSwitchIn(window))
      .toHaveAccessibleDescription(text("settings.projectTrust.about"));
    await closeSettingsIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    await openSettingsIn(window);
    await rowOfProject(window, "site").click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();
    await openSettingsIn(window);
    await rowOfProject(window, "site").click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();

    await openSettingsIn(window);
    const shownAt = address();
    await reload();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();
    expect(address()).toBe(shownAt);
  });

  it("switches Project Trust for all Projects off and on, as the Host reports it, also from another Client, and shows it as it was after a reload", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    await openSettingsIn(window);
    await expectOn(projectTrustSwitchIn(window), true);

    await projectTrustSwitchIn(window).click();
    await expectOn(projectTrustSwitchIn(window), false);
    await expect.poll(() => projectTrustAtHost(host)).toBe(false);
    await expectSwitchShows(window, true);
    await reload();
    await openSettingsIn(window);
    await expectOn(projectTrustSwitchIn(window), false);
    await projectTrustSwitchIn(window).click();
    await expectOn(projectTrustSwitchIn(window), true);
    await expect.poll(() => projectTrustAtHost(host)).toBe(true);
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    await expectOn(projectTrustSwitchIn(window), false);
  });

  it("opens at a Project with Project settings in the menu on its row, with its name and folder; its switch is switched off and on, for that Project alone, shows another Client's change, and is as it was after a reload", async () => {
    const host = await startHost();
    await startSessions(host, [app, site]);
    const { reload, window } = openWindow();
    const projectPage = settingsPageIn(window, "frame.projectSettings");
    const switchOfSite = projectTrustSwitchIn(window, "frame.projectSettings");

    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expect.element(projectPage.getByText(site, { exact: true })).toBeVisible();
    await expect
      .element(switchOfSite)
      .toHaveAccessibleDescription(text("settings.projectTrust.ofProject"));
    await expectOn(switchOfSite, true);
    await switchOfSite.click();
    await expectOn(switchOfSite, false);
    await expect
      .poll(() => projectsTrustAtHost(host))
      .toEqual([
        [app, true],
        [site, false],
      ]);
    await reload();
    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expectOn(switchOfSite, false);
    await openProjectSettingsIn(window, "app");
    await expect.element(projectPage.getByRole("heading", { name: "app" })).toBeVisible();
    await expectOn(projectTrustSwitchIn(window, "frame.projectSettings"), true);
    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expectOn(switchOfSite, false);
    await switchOfSite.click();
    await expectOn(switchOfSite, true);
    await expect
      .poll(() => projectsTrustAtHost(host))
      .toEqual([
        [app, true],
        [site, true],
      ]);
    const siteId = await projectIdOf(host, site);
    await askHost(host, (client) =>
      client.ChangeProjectTrust({ projectId: siteId, projectTrust: false }),
    );
    await expectOn(switchOfSite, false);
  });

  it("shows a Project's switch off and locked, with its reason, while Project Trust is off for all Projects, and the Project's own setting once it is on again", async () => {
    const host = await startHost();
    await startSessions(host, [app, site]);
    const siteId = await projectIdOf(host, site);
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    const { window } = openWindow();
    const shown = projectTrustSwitchIn(window, "frame.projectSettings");

    await openProjectSettingsIn(window, "app");
    await expectOn(shown, false);
    await expect.element(shown).toBeDisabled();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(
        `${text("settings.projectTrust.ofProject")} ${text("settings.projectTrust.locked")}`,
      );
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: true }));
    await expectOn(shown, true);
    await expect.element(shown).toBeEnabled();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(text("settings.projectTrust.ofProject"));

    await askHost(host, (client) =>
      client.ChangeProjectTrust({ projectId: siteId, projectTrust: false }),
    );
    await openProjectSettingsIn(window, "site");
    await expectOn(shown, false);
    await expect.element(shown).toBeEnabled();
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    await expect.element(shown).toBeDisabled();
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: true }));
    await expect.element(shown).toBeEnabled();
    await expectOn(shown, false);
  });

  it("opens the menu on a Project's row by keyboard as well, and the row's New Session control still starts and opens a Session, also from the Settings page", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { address, window } = openWindow();
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    projectMenuIn(window, "app").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(window.getByRole("menuitem", { name: text("frame.projectSettings") }))
      .toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(settingsPageIn(window, "frame.projectSettings")).toBeVisible();

    const before = sessionIdIn(address());
    await newSessionIn(window, "app").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(before);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.poll(() => settingsPageIn(window, "frame.projectSettings").query()).toBeNull();
    await expect.poll(async () => (await sessionsOf(host))[0]?.sessions.length).toBe(2);
  });

  it("a change of a Project's switch that does not reach the Host leaves it as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openProjectSettingsIn(window, "app");
    const shown = projectTrustSwitchIn(window, "frame.projectSettings");
    await expectOn(shown, true);

    await commands.stopHost(host.url);
    await shown.click();

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    await expectOn(shown, true);
  });

  it("shows the idle time in force, 30 minutes at first, offers the eight choices in Orca's order, keeps a pick across a reload, and shows another Client's change", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    const shown = idleTimeIn(window);

    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));
    await expect.element(shown).toHaveAccessibleDescription(text("settings.idleTime.about"));
    await shown.click();
    await expect
      .poll(() =>
        window
          .getByRole("listbox", { name: text("settings.idleTime") })
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(idleTimeTexts.map((key) => text(key)));
    await window.getByRole("option", { name: text("settings.idleTime.60") }).click();
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.60"));
    await expect.poll(() => idleTimeAtHost(host)).toBe(60);

    await reload();
    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.60"));
    await askHost(host, (client) => client.ChangeBenchSettings({ idleTime: null }));
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.never"));
    await shown.click();
    await window.getByRole("option", { name: text("settings.idleTime.1440") }).click();
    await expect.poll(() => idleTimeAtHost(host)).toBe(1440);
  });

  it("shows what Enter does while a Turn runs, sending into it at first, keeps a pick across a reload, and shows another Client's change", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    const shown = settingsPageIn(window).getByRole("combobox", { name: text("settings.enter") });
    const atHost = async () =>
      (await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead))).pipe(
        Option.map(({ enterWhileTurnRuns }) => enterWhileTurnRuns),
        Option.getOrUndefined,
      );

    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.enter.send"));
    await expect.element(shown).toHaveAccessibleDescription(text("settings.enter.about"));
    await shown.click();
    await window.getByRole("option", { name: text("settings.enter.queue") }).click();
    await expect.element(shown).toHaveTextContent(text("settings.enter.queue"));
    await expect.poll(atHost).toBe("queue");

    await reload();
    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.enter.queue"));
    await askHost(host, (client) => client.ChangeBenchSettings({ enterWhileTurnRuns: "send" }));
    await expect.element(shown).toHaveTextContent(text("settings.enter.send"));
  });

  it("switches going on after a restart off and on, on at first, keeps it across a reload, and shows another Client's change; switched off, a cut Turn stays cut", async () => {
    const { host, playUntil, reload, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
    const shown = settingsPageIn(window).getByRole("switch", {
      name: text("settings.continueCutTurns"),
    });
    const atHost = async (of: RunningHost) =>
      (await askHost(of, (client) => client.OpenBenchSettings().pipe(Stream.runHead))).pipe(
        Option.map(({ continueCutTurns }) => continueCutTurns),
        Option.getOrUndefined,
      );

    await openSettingsIn(window);
    await expect.element(shown).toBeChecked();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(text("settings.continueCutTurns.about"));
    await shown.click();
    await expect.element(shown).not.toBeChecked();
    await expect.poll(() => atHost(host)).toBe(false);
    await reload();
    await openSettingsIn(window);
    await expect.element(shown).not.toBeChecked();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: true }));
    await expect.element(shown).toBeChecked();
    await shown.click();
    await expect.poll(() => atHost(host)).toBe(false);
    await closeSettingsIn(window);
    await sendIn(window, await commands.recordedMessage(continuedTurn));
    await playUntil(itsCommandRuns);

    await commands.stopHostMovingClock(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      recording: continuedTurn,
      clockAt: 60_000,
    });
    await expect
      .element(regionIn(window).getByText(text("session.turn.cut")), { timeout: 10_000 })
      .toBeVisible();
    await commands.advanceClock(back.url, 300_000);
    await askHost(back, (client) =>
      client.RenameSession({ sessionId: sessionId(), title: "After five minutes" }),
    );
    await expect.element(window.getByText("After five minutes").first()).toBeVisible();

    await expect.poll(async () => (await savedSession(back, sessionId()))?.turns.length).toBe(1);
    await expect
      .poll(() => regionIn(window).getByText(text("session.continued")).query())
      .toBeNull();
    await openSettingsIn(window);
    await shown.click();
    await expect.poll(() => atHost(back)).toBe(true);
  });

  it("a pick of the idle time that does not reach the Host leaves it as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openSettingsIn(window);
    const shown = idleTimeIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));

    await commands.stopHost(host.url);
    await shown.click();
    await window.getByRole("option", { name: text("settings.idleTime.15") }).click();

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));
  });

  it("a fault in the Settings page shows the soft message of the main area's fault boundary, whose Close leaves the page, while the sidebar still lists and opens Sessions", async () => {
    shell.throwing = ["settingsPage"];
    const host = await startHost();
    await startSessions(host, [app, site]);
    const { window } = openWindow();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    const page = settingsPageIn(window);

    await openSettingsIn(window);
    await expect.element(page.getByText(text("fault.settingsPage"))).toBeVisible();
    await expect.element(page.getByRole("button", { name: text("fault.retry") })).toBeVisible();
    await page.getByRole("button", { name: text("fault.close") }).click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await openSettingsIn(window);
    await expect.element(page.getByText(text("fault.settingsPage"))).toBeVisible();
    await rowOfProject(window, "app").click();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.element(messageBoxIn(window)).toBeVisible();
  });

  it("keeps the open Session where the user had scrolled to while the Settings page covers it", async () => {
    const { list, playUntil, window } = await sessionInWindow({ recording: stoppedTurn }, 300);
    const [task = ""] = await commands.recordedMessages(stoppedTurn);
    await sendIn(window, task);
    await playUntil(answerArriving);
    await stopButtonIn(window).click();
    await playUntil(turnEnded);
    await expect.poll(() => scrollRangeOf(list())).toBeGreaterThan(300);
    scrollListTo(list(), 40);
    await expect.poll(() => list()?.scrollTop).toBe(40);
    await expect
      .element(window.getByRole("button", { name: text("session.latest") }))
      .toBeVisible();

    await openSettingsIn(window);
    await closeSettingsIn(window);

    await expect.poll(() => list()?.scrollTop).toBe(40);
    await expect
      .element(window.getByRole("button", { name: text("session.latest") }))
      .toBeVisible();
  });
});

const turnChangingFiles = async (
  files: Readonly<Record<string, string>>,
  changes: FileChanges,
  { width = "100%", recording }: { readonly width?: string; readonly recording?: string } = {},
) => {
  const folder = await commands.makeRepository(files);
  const host = await startHost(recording === undefined ? {} : { recording });
  const [session] = await startSessions(host, [folder]);
  const sessionId = () => session?.id ?? SessionId.make("");
  const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900, { width });
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  await setAsRecorded(host, sessionId(), opened.window, recording);
  await sendIn(opened.window, await commands.recordedMessage(recording));
  await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
  await commands.changeRepository(folder, changes);
  const playUntil = playUntilIn(host, sessionId);
  await playUntil((saved) => (saved.turns[0]?.changes ?? null) !== null);
  return { ...opened, folder, host, playUntil, sessionId };
};

const changesCardIn = (window: FrameLocator, files: string | RegExp) =>
  window.getByRole("region", { name: files });

const fileRowsOf = (all: (selector: string) => ReadonlyArray<Element>, files: string) =>
  all(`section[aria-label="${files}"] li`).map((row) => row.textContent);

describe("the card of the files a Turn changed", () => {
  it("shows the files under the answer: four, then Show 2 more and Show less, with Show changes", async () => {
    const { all, window } = await turnChangingFiles(
      {
        "src/app.ts": "one\ntwo\nthree\n",
        "README.md": "# App\n",
        "old/notes.txt": "a\nb\nc\n",
      },
      {
        write: {
          "src/app.ts": "one\n2\nthree\nfour\n",
          "src/new-module.ts": "export const x = 1;\nexport const y = 2;\n",
          "docs/guide.md": "# Guide\n",
          "z-last.txt": "z\n",
        },
        binary: ["assets/logo.png"],
        remove: ["old/notes.txt"],
      },
    );
    const head = "6 files changed";
    const card = changesCardIn(window, head);

    await expect.element(card).toBeVisible();
    await expect.element(answerIn(window)).toBeVisible();
    await expect
      .poll(() => fileRowsOf(all, head))
      .toEqual([
        "assets/logo.pngnewbinary",
        "docs/guide.mdnew+1",
        "old/notes.txtdeleted−3",
        "src/app.ts+2−1",
      ]);
    expect(all(`section[aria-label="${head}"] > div`)[0]?.textContent).toBe(
      `${head}+6−4${text("session.changes.show")}`,
    );
    // The card follows the answer and the Turn's end in the conversation.
    expect(all("[data-turn]").at(-1)?.lastElementChild?.getAttribute("aria-label")).toBe(head);

    await card
      .getByRole("button", { name: text("session.changes.showMore", { count: "2" }) })
      .click();
    await expect
      .poll(() => fileRowsOf(all, head))
      .toEqual([
        "assets/logo.pngnewbinary",
        "docs/guide.mdnew+1",
        "old/notes.txtdeleted−3",
        "src/app.ts+2−1",
        "src/new-module.tsnew+2",
        "z-last.txtnew+1",
      ]);
    await card.getByRole("button", { name: text("session.changes.showLess") }).click();
    await expect.poll(() => fileRowsOf(all, head).length).toBe(4);
  });

  it("is there again after a reload", async () => {
    const { all, reload, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );
    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();

    await reload();

    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();
    await expect.poll(() => fileRowsOf(all, "1 file changed")).toEqual(["a.txt+1"]);
  });

  it("ends the card of a Turn that changed more files than its list holds with how many it does not list", async () => {
    const written = Object.fromEntries(
      Array.from({ length: 203 }, (_, at) => [`f${String(at).padStart(3, "0")}.txt`, "x\n"]),
    );
    const { all, window } = await turnChangingFiles({ "a.txt": "a\n" }, { write: written });
    const head = "203 files changed";
    const card = changesCardIn(window, head);

    const lastLine = () => all(`section[aria-label="${head}"] > *`).at(-1)?.textContent;
    const notListed = text("session.changes.notListed", { count: "3" });

    await expect.element(card).toBeVisible();
    await expect.poll(lastLine).toBe(notListed);
    await card
      .getByRole("button", { name: text("session.changes.showMore", { count: "196" }) })
      .click();
    await expect
      .poll(() => [fileRowsOf(all, head).length, fileRowsOf(all, head).at(-1), lastLine()])
      .toEqual([200, "f199.txtnew+1", notListed]);
  });

  it("shows the card of a Turn the Host's stop cut once the Host is back", async () => {
    const folder = await commands.makeRepository({ "a.txt": "a\n" });
    const host = await startHost();
    const [session] = await startSessions(host, [folder]);
    const sessionId = () => session?.id ?? SessionId.make("");
    const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900);
    await expect.element(messageBoxIn(opened.window)).toBeVisible();
    await setAsRecorded(host, sessionId(), opened.window);
    await sendIn(opened.window, await commands.recordedMessage());
    await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    await commands.changeRepository(folder, { write: { "a.txt": "a\nb\n" } });
    await playUntilIn(host, sessionId)(answerArriving);

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const again = openWindow("", 900);

    await expect.element(regionIn(again.window).getByText(text("session.turn.cut"))).toBeVisible();
    await expect.element(changesCardIn(again.window, "1 file changed")).toBeVisible();
    await expect.poll(() => fileRowsOf(again.all, "1 file changed")).toEqual(["a.txt+1"]);
  });

  it("shows no card under a Turn that changed nothing", async () => {
    const { reload, window } = await turnChangingFiles({ "a.txt": "a\n" }, {});

    // After a reload the page holds the Session as saved, with the Turn's empty list.
    await reload();

    await expect.element(answerIn(window)).toBeVisible();
    expect(changesCardIn(window, /files? changed/u).query()).toBeNull();
  });
});

const panelIn = (window: FrameLocator) =>
  window.getByRole("complementary", { name: text("session.changes.panel") });

const panelPartsOf = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("aside [data-file]").map(
    (part) =>
      `${part.getAttribute("data-file")} ${part.querySelector("button")?.getAttribute("aria-expanded")}`,
  );

const panelLinesOf = (all: (selector: string) => ReadonlyArray<Element>, path: string) =>
  all(`aside [data-file="${path}"] [data-slot=diff-line]`).map((line) =>
    line.textContent.replaceAll(/\s+/gu, " ").trim(),
  );

const edges = (element: Element | null | undefined) => {
  const box = element?.getBoundingClientRect();
  return [box?.top, box?.bottom];
};

const numberedLines = (count: number, word: string) =>
  Array.from({ length: count }, (_, at) => `${word} ${at + 1}\n`).join("");

describe("the diff panel", () => {
  it("Show changes opens it beside the conversation with every file's part open, each with its lines and numbers; it closes from its own control and the conversation stays as it was", async () => {
    const { all, items, window } = await turnChangingFiles(
      { "src/app.ts": "one\ntwo\nthree\n", "old.txt": "gone\n" },
      { write: { "src/app.ts": "one\n2\nthree\n", "new.md": "# New\n" }, remove: ["old.txt"] },
    );
    await expect.element(changesCardIn(window, "3 files changed")).toBeVisible();
    const before = items();

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect.element(panelIn(window)).toBeVisible();
    await expect
      .poll(() =>
        all("aside [data-file]").map(
          (part) =>
            `${part.getAttribute("data-file")} ${part.querySelector("[data-slot=line-counts]")?.textContent}`,
        ),
      )
      .toEqual(["new.md +1", "old.txt −1", "src/app.ts +1−1"]);
    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["new.md true", "old.txt true", "src/app.ts true"]);
    await expect
      .poll(() => panelLinesOf(all, "src/app.ts"))
      .toEqual(["1 one", "2−two", "2+2", "3 three"]);
    await expect.poll(() => panelLinesOf(all, "old.txt")).toEqual(["1−gone"]);
    await expect.poll(() => panelLinesOf(all, "new.md")).toEqual(["1+# New"]);
    // The panel's head stands level with the Session's.
    await expect.poll(() => edges(all("aside h2")[0]?.parentElement)).toEqual([0, 48]);
    expect(edges(all("header")[0])).toEqual([0, 48]);

    await panelIn(window)
      .getByRole("button", { name: text("session.changes.close") })
      .click();

    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.poll(items).toEqual(before);
    await expect.element(answerIn(window)).toBeVisible();
  });

  it("a click on a file in the card opens it with that file first and open and the others folded; a part folds and opens from its head, and a long part shows 90 lines and the rest on its control", async () => {
    const { all, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n", "long.txt": numberedLines(120, "line"), "z.txt": "z\n" } },
    );

    await changesCardIn(window, "3 files changed")
      .getByRole("button", { name: /^long\.txt/u })
      .click();

    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt true", "a.txt false", "z.txt false"]);
    await expect.poll(() => panelLinesOf(all, "long.txt").length).toBe(90);
    await panelIn(window)
      .getByRole("button", { name: text("session.diff.showAll", { lines: "120" }) })
      .click();
    await expect.poll(() => panelLinesOf(all, "long.txt").at(-1)).toBe("120+line 120");
    expect(panelLinesOf(all, "long.txt")).toHaveLength(120);

    await panelIn(window)
      .getByRole("button", { name: /^long\.txt/u })
      .click();
    await panelIn(window)
      .getByRole("button", { name: /^a\.txt/u })
      .click();

    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt false", "a.txt true", "z.txt false"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
    expect(panelLinesOf(all, "long.txt")).toEqual([]);

    // Opened again from the same file, the panel draws its parts anew.
    await changesCardIn(window, "3 files changed")
      .getByRole("button", { name: /^long\.txt/u })
      .click();
    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt true", "a.txt false", "z.txt false"]);
  });

  it("says so in place for a binary file and a file the Host cut, and in the panel's place when the changes are no longer available, and Try again asks the Host again", async () => {
    const { all, folder, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "many.txt": numberedLines(2100, "row") }, binary: ["logo.png"] },
    );
    const refs = await commands.removeSnapshots(folder);

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect
      .element(panelIn(window).getByText(text("session.changes.unavailable")))
      .toBeVisible();
    await commands.restoreSnapshots(folder, refs);
    await panelIn(window)
      .getByRole("button", { name: text("session.changes.tryAgain") })
      .click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["logo.png true", "many.txt true"]);
    await expect
      .element(panelIn(window).getByText(text("session.changes.binaryFile")))
      .toBeVisible();
    await expect.element(panelIn(window).getByText(text("session.changes.cutFile"))).toBeVisible();
    await panelIn(window)
      .getByRole("button", { name: text("session.diff.showAll", { lines: "2000" }) })
      .click();
    await expect.poll(() => panelLinesOf(all, "many.txt").length).toBe(2000);
  });

  it("stays as it is while a Turn runs in the Session", async () => {
    const { all, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n", "b.txt": "b\n" } },
      { recording: secondTurn },
    );
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^b\.txt/u })
      .click();
    await panelIn(window)
      .getByRole("button", { name: /^a\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);

    const [, second = ""] = await commands.recordedMessages(secondTurn);
    await sendIn(window, second);
    await expect.poll(() => all("[data-state=running]").length).toBe(1);
    expect(panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((ended) => ended.end !== null),
    );
    await expect.poll(() => all("[data-turn][data-state=ended]").length).toBe(2);

    expect(panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    expect(panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
  });
});

const changesControlIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.changes.panel"), exact: true });

const turnPickIn = (window: FrameLocator) =>
  window.getByRole("combobox", { name: text("session.changes.turn") });

const sheetIn = (window: FrameLocator) =>
  window.getByRole("dialog", { name: text("session.changes.panel") });

// The recorded messages of second-turn as the pick shows how they begin: their whole words
// within their first 48 characters, and an ellipsis.
const turnLabels = [
  "Turn 1: Remember the code word teapot. Reply with the…",
  "Turn 2: What was the code word I asked you to remember?…",
] as const;

// The recording of two Turns, each answering its own message.
const secondTurn = "second-turn";

/** `scrollWidth` and `clientWidth` round to whole pixels (CSSOM View, §7). */
const textAndFitOf = (element: Element | undefined) => {
  if (element === undefined) {
    return "";
  }
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  const whole = range.getBoundingClientRect().width <= element.getBoundingClientRect().width;
  return `${element.textContent ?? ""} ${whole ? "whole" : "cut"}`;
};

const whole = (text: string) => `${text} whole`;
const cut = (text: string) => `${text} cut`;

// Chromium lays out in multiples of 1/64 px (Blink's LayoutUnit), and a sum of three such lengths
// may round apart.
const subpixel = 0.05;
const near = (length: number, to: number) => Math.abs(length - to) <= subpixel;

const headAsDrawnIn = (all: (selector: string) => ReadonlyArray<Element>) => {
  const header = all("main header")[0];
  const heading = all("main header h1")[0];
  const folder = all("main header h2")[0];
  const style = header?.ownerDocument.defaultView?.getComputedStyle(header);
  if (
    header === undefined ||
    heading === undefined ||
    folder === undefined ||
    style === undefined
  ) {
    return undefined;
  }
  const content =
    header.getBoundingClientRect().width -
    ["padding-left", "padding-right", "border-left-width", "border-right-width"].reduce(
      (sum, side) => sum + Number.parseFloat(style.getPropertyValue(side)),
      0,
    );
  const titleBox = heading.getBoundingClientRect();
  const folderBox = folder.getBoundingClientRect();
  const cap = 0.4 * content;
  const used = folderBox.right - titleBox.left;
  return {
    title: textAndFitOf(heading),
    folder: textAndFitOf(folder.querySelector("span") ?? undefined),
    folderWidth: near(folderBox.width, 64)
      ? "4rem floor"
      : near(folderBox.width, cap)
        ? "two-fifths cap"
        : folderBox.width > 64 && folderBox.width < cap
          ? "between"
          : `${folderBox.width}px, outside 4rem to ${cap}px`,
    room: near(used, content)
      ? "filled"
      : used < content
        ? "left"
        : `overflowing by ${used - content}px`,
    gap: folderBox.left - titleBox.right,
  };
};

const twoTurnsChangingFiles = async ({
  width = "100%",
  folderName,
}: { readonly width?: string; readonly folderName?: string } = {}) => {
  const folder = await commands.makeRepository({ "a.txt": "a\n" }, folderName);
  const host = await startHost({ recording: secondTurn });
  const [session] = await startSessions(host, [folder]);
  const sessionId = () => session?.id ?? SessionId.make("");
  const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900, { width });
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  await setAsRecorded(host, sessionId(), opened.window, secondTurn);
  const messages = await commands.recordedMessages(secondTurn);
  const playUntil = playUntilIn(host, sessionId);
  const changing: ReadonlyArray<FileChanges> = [
    { write: { "a.txt": "a\nb\n" } },
    { write: { "b.txt": "b\n", "c.txt": "c\n" } },
  ];
  for (const [at, changes] of changing.entries()) {
    await sendIn(opened.window, messages[at] ?? "");
    await expect.poll(() => commands.snapshotsIn(folder), { timeout: 10_000 }).toBe(2 * at + 1);
    await commands.changeRepository(folder, changes);
    await playUntil((saved) => (saved.turns[at]?.changes ?? null) !== null);
  }
  await expect.element(changesCardIn(opened.window, "2 files changed")).toBeVisible();
  return { ...opened, folder, host, sessionId };
};

const headTitles = {
  tiny: "QA",
  short: "QA renamed via slash",
  long: "Tests for the record checks, the docs site, and the sensor archive importer",
} as const;

const headGap = expect.closeTo(12, 1);

type HeadDrawn = Exclude<ReturnType<typeof headAsDrawnIn>, undefined>;

/** The head under the tiny, the short and the long title, in that order. */
type HeadUnderTitles = readonly [HeadDrawn, HeadDrawn, HeadDrawn];

const bothWhole = (title: string, folder: string): HeadDrawn => ({
  title: whole(title),
  folder: whole(folder),
  folderWidth: "between",
  room: "left",
  gap: headGap,
});

const longTitleCutBeside = (folder: string): HeadDrawn => ({
  title: cut(headTitles.long),
  folder: cut(folder),
  folderWidth: "4rem floor",
  room: "filled",
  gap: headGap,
});

const headUnderEachTitle = async (
  { all, host, sessionId }: Awaited<ReturnType<typeof twoTurnsChangingFiles>>,
  drawn: HeadUnderTitles,
) => {
  for (const [at, title] of [headTitles.tiny, headTitles.short, headTitles.long].entries()) {
    await renamedByHost(host, all, sessionId(), title);
    await expect.poll(() => headAsDrawnIn(all)).toEqual(drawn[at]);
  }
};

const headAtEachWidth = async (
  fixture: Awaited<ReturnType<typeof twoTurnsChangingFiles>>,
  drawn: {
    readonly panelOpen: HeadUnderTitles;
    readonly panelClosed: HeadUnderTitles;
    readonly wide: HeadUnderTitles;
  },
) => {
  const { view, window } = fixture;
  await changesControlIn(window).click();
  await expect.element(panelIn(window)).toBeVisible();
  await headUnderEachTitle(fixture, drawn.panelOpen);

  await changesControlIn(window).click();
  await expect.poll(() => panelIn(window).query()).toBeNull();
  await headUnderEachTitle(fixture, drawn.panelClosed);

  await changesControlIn(window).click();
  const frame = document.querySelector<HTMLIFrameElement>("iframe");
  if (frame !== null) {
    frame.style.width = "2400px";
  }
  await expect.poll(() => view()?.innerWidth).toBe(2400);
  await expect.element(panelIn(window)).toBeVisible();
  await headUnderEachTitle(fixture, drawn.wide);
};

describe("the Changes control and the pick of Turns", () => {
  it("the control at the right end of the Session's head opens the panel at the newest Turn that changed files with every part open, shows as pressed, and closes it on the next click", async () => {
    const { all, window } = await twoTurnsChangingFiles();
    const control = changesControlIn(window);
    await expect.element(control).toBeEnabled();
    await expect.element(control).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() => {
        const box = control.element().getBoundingClientRect();
        const main = all("main")[0]?.getBoundingClientRect();
        return [box.top >= 0, box.bottom <= 48, (main?.right ?? 0) - box.right];
      })
      .toEqual([true, true, 16]);

    await control.click();

    await expect.element(panelIn(window)).toBeVisible();
    await expect.poll(() => panelPartsOf(all)).toEqual(["b.txt true", "c.txt true"]);
    await expect.element(control).toHaveAttribute("aria-pressed", "true");
    await expect.element(turnPickIn(window)).toHaveTextContent(turnLabels[1]);

    await control.click();

    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(control).toHaveAttribute("aria-pressed", "false");
  });

  it("the control is disabled in a Session without changes, and disabled with its reason on hover in a folder that is no Git repository", async () => {
    const { window: unchanged } = await turnChangingFiles({ "a.txt": "a\n" }, {});
    await expect.element(answerIn(unchanged)).toBeVisible();
    await expect.element(changesControlIn(unchanged)).toBeDisabled();
    await expect.element(changesControlIn(unchanged)).not.toHaveAttribute("aria-description");

    const folder = await commands.makeFolder({ "a.txt": "a\n" });
    const host = await startHost();
    const [session] = await startSessions(host, [folder]);
    const sessionId = () => session?.id ?? SessionId.make("");
    const { window } = openWindow(addressOf(await hostIdOf(host), sessionId()), 900);
    await expect.element(messageBoxIn(window)).toBeVisible();
    await setAsRecorded(host, sessionId(), window);
    await sendIn(window, await commands.recordedMessage());
    await commands.changeRepository(folder, { write: { "a.txt": "a\nb\n" } });
    await playUntilIn(
      host,
      sessionId,
    )((saved) => saved.turns[0]?.end !== null && saved.turns.length === 1);

    const reason = text("session.changes.noRepository");
    await expect.element(changesControlIn(window)).toHaveAccessibleDescription(reason);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-disabled", "true");
    await expect.element(changesControlIn(window)).toHaveAttribute("title", reason);
    const control = changesControlIn(window).element();
    const lookOf = () => {
      const style = getComputedStyle(control);
      return [style.backgroundColor, style.color];
    };
    const resting = lookOf();
    await userEvent.hover(changesControlIn(window));
    await expect
      .poll(() => ({
        hovered: control.matches(":hover"),
        moving: control.getAnimations().length,
        look: lookOf(),
      }))
      .toEqual({ hovered: true, moving: 0, look: resting });
    const top = control.getBoundingClientRect().top;
    await userEvent.pointer({ target: changesControlIn(window), keys: "[MouseLeft>]" });
    try {
      await expect
        .poll(() => ({
          pressed: control.matches(":active"),
          moving: control.getAnimations().length,
          top: control.getBoundingClientRect().top,
        }))
        .toEqual({ pressed: true, moving: 0, top });
    } finally {
      await userEvent.pointer("[/MouseLeft]");
    }
    await expect.poll(() => sheetIn(window).query() ?? panelIn(window).query()).toBeNull();
    control.focus();
    await userEvent.tab({ shift: true });
    await expect.element(changesControlIn(window)).not.toHaveFocus();
    await userEvent.tab();
    await expect.element(changesControlIn(window)).toHaveFocus();
  });

  it("in a folder that stopped being a Git repository after a Turn that changed files, the control stays disabled with its reason and opens nothing", async () => {
    const { folder, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );
    await expect.element(changesControlIn(window)).toBeEnabled();
    await commands.unmakeRepository(folder);

    await sendIn(window, await commands.recordedMessage());
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((turn) => turn.end !== null),
    );

    const reason = text("session.changes.noRepository");
    await expect.element(changesControlIn(window)).toHaveAccessibleDescription(reason);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-disabled", "true");
    await changesControlIn(window).click({ force: true });
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "false");
  });

  it("another Turn picked in the panel shows that Turn's files, with every part open", async () => {
    const { all, window } = await twoTurnsChangingFiles();
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^c\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);

    await turnPickIn(window).click();
    const options = window.getByRole("option");
    await expect
      .poll(() => options.elements().map((option) => option.textContent))
      .toEqual([turnLabels[0], turnLabels[1]]);
    await window.getByRole("option", { name: turnLabels[0] }).click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
    await expect.element(turnPickIn(window)).toHaveTextContent(turnLabels[0]);
  });

  it("opens the pick of Turns with no style element, which the Shell's policy refuses", async () => {
    const { all, view, window } = await twoTurnsChangingFiles();
    const page = view()?.document;
    if (page === undefined) {
      throw new Error("The Window's page has not loaded.");
    }
    const probe = page.createElement("style");
    probe.textContent = "a {}";
    page.head.append(probe);
    probe.remove();
    await expect.poll(() => shell.refused).toEqual(["style-src-elem enforce"]);
    expect(shell.styleElements).toBe(1);
    shell.refused.length = 0;
    shell.styleElements = 0;
    await changesControlIn(window).click();

    await turnPickIn(window).click();

    await expect.poll(() => window.getByRole("option").elements().length).toBe(2);
    expect(all("style")).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => window.getByRole("option").query()).toBeNull();
    expect(shell.refused).toEqual([]);
  });

  it("in a Window narrower than 1,100 pixels the panel opens as a sheet over the main area and closes from its control, and is a column again in a wider one", async () => {
    const { all, window } = await twoTurnsChangingFiles({ width: "900px" });

    await changesControlIn(window).click();

    await expect.element(sheetIn(window)).toBeVisible();
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect
      .poll(() =>
        all("[role=dialog] [data-file]").map(
          (part) =>
            `${part.getAttribute("data-file")} ${part.querySelector("button")?.getAttribute("aria-expanded")}`,
        ),
      )
      .toEqual(["b.txt true", "c.txt true"]);
    // Once it has slid in, it covers the main area from the Window's right edge, top to bottom.
    await expect
      .poll(() => {
        const sheet = all("[role=dialog]")[0]?.getBoundingClientRect();
        const main = all("main")[0]?.getBoundingClientRect();
        return [
          sheet?.right,
          (sheet?.left ?? Infinity) <= (main?.left ?? 0),
          sheet?.top,
          sheet?.bottom,
        ];
      })
      .toEqual([900, true, 0, 900]);

    await sheetIn(window)
      .getByRole("button", { name: text("session.changes.close") })
      .click();

    await expect.poll(() => sheetIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "false");
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: text("session.changes.show") })
      .click();
    await expect.element(sheetIn(window)).toBeVisible();
    const frame = document.querySelector<HTMLIFrameElement>("iframe");
    if (frame !== null) {
      frame.style.width = "1200px";
    }
    await expect.element(panelIn(window)).toBeVisible();
    await expect.poll(() => sheetIn(window).query()).toBeNull();
  });

  for (const folderName of [
    "weather-station-sensor-readings-archive",
    "dm-bench-qa-b-repo-a-longname-tO4WNP",
  ]) {
    it(`the long folder name ${folderName} is cut first, to at most two fifths of the head and no less than 4rem, so a title that fits shows whole to the subpixel, at the width the Shell opens the Window with the panel open and closed and in a wide one`, async () => {
      const fixture = await twoTurnsChangingFiles({ width: "1100px", folderName });
      await headAtEachWidth(fixture, {
        panelOpen: [
          {
            title: whole(headTitles.tiny),
            folder: cut(folderName),
            folderWidth: "two-fifths cap",
            room: "left",
            gap: headGap,
          },
          {
            title: whole(headTitles.short),
            folder: cut(folderName),
            folderWidth: "between",
            room: "filled",
            gap: headGap,
          },
          longTitleCutBeside(folderName),
        ],
        panelClosed: [
          bothWhole(headTitles.tiny, folderName),
          bothWhole(headTitles.short, folderName),
          {
            title: whole(headTitles.long),
            folder: cut(folderName),
            folderWidth: "between",
            room: "filled",
            gap: headGap,
          },
        ],
        wide: [
          bothWhole(headTitles.tiny, folderName),
          bothWhole(headTitles.short, folderName),
          bothWhole(headTitles.long, folderName),
        ],
      });
    });
  }

  it("a short folder name sits beside a title that fits, both whole, and is cut to 4rem before a long title is cut, at the width the Shell opens the Window with the panel open and closed and in a wide one", async () => {
    const fixture = await twoTurnsChangingFiles({ width: "1100px", folderName: "dm-bench" });
    const everyTitleWhole: HeadUnderTitles = [
      bothWhole(headTitles.tiny, "dm-bench"),
      bothWhole(headTitles.short, "dm-bench"),
      bothWhole(headTitles.long, "dm-bench"),
    ];
    await headAtEachWidth(fixture, {
      panelOpen: [
        bothWhole(headTitles.tiny, "dm-bench"),
        bothWhole(headTitles.short, "dm-bench"),
        longTitleCutBeside("dm-bench"),
      ],
      panelClosed: everyTitleWhole,
      wide: everyTitleWhole,
    });
  });

  it("keeps the sheet closed while the Settings page covers the Session, also once the Window narrows, and shows it again when the page closes", async () => {
    const { view, window } = await twoTurnsChangingFiles({ width: "1200px" });
    await changesControlIn(window).click();
    await expect.element(panelIn(window)).toBeVisible();
    await openSettingsIn(window);

    const frame = document.querySelector<HTMLIFrameElement>("iframe");
    if (frame !== null) {
      frame.style.width = "900px";
    }
    await expect.poll(() => view()?.innerWidth).toBe(900);
    await notificationsSwitchIn(window).click();
    await expectSwitchShows(window, false);
    await expect.poll(() => sheetIn(window).query()).toBeNull();

    await window.getByRole("button", { name: text("settings.close") }).click();
    await expect.element(sheetIn(window)).toBeVisible();
  });

  it("keeps the panel's Turn and file per Session across a switch to another Session and back", async () => {
    const { address, all, folder, host, sessionId, window } = await twoTurnsChangingFiles();
    await startSessions(host, [site]);
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^c\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);

    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(sessionId());
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toBeDisabled();
    await rowOfProject(window, folder.split("/").at(-1) ?? "").click();

    await expect.poll(() => sessionIdIn(address())).toBe(sessionId());
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "true");
  });
});

describe("the fault boundaries", () => {
  it("a child that throws in the sidebar shows the soft message with Retry there, while the open Session still takes a message; Retry draws the sidebar again once it no longer throws", async () => {
    shell.throwing = ["sidebar"];
    const { all, playUntil, window } = await sessionInWindow();

    await expect.element(window.getByText(text("fault.sidebar"))).toBeVisible();
    expect(sidebarIn(window).query()).toBeNull();
    await sendIn(window, await commands.recordedMessage());
    await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();

    shell.throwing.splice(0);
    await window.getByRole("button", { name: text("fault.retry") }).click();

    await expect.element(sidebarIn(window)).toBeVisible();
    await expect.poll(() => all("[data-session]").length).toBe(1);
  });

  it("a child that throws in the main area shows the soft message with Retry there, while the sidebar still lists and opens Sessions; Retry draws it again", async () => {
    shell.throwing = ["mainArea"];
    const host = await startHost();
    const [first, second] = await startSessions(host, [app, site]);
    const { address, all, window } = openWindow(addressOf(await hostIdOf(host), first?.id ?? ""));

    await expect.element(window.getByText(text("fault.mainArea"))).toBeVisible();
    expect(messageBoxIn(window).query()).toBeNull();
    await expect.poll(() => all("[data-session]").length).toBe(2);
    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).toBe(second?.id);
    await expect.poll(() => rowIn(all, second?.id ?? "")?.open).toBe(true);

    shell.throwing.splice(0);
    await window.getByRole("button", { name: text("fault.retry") }).click();

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
  });

  it("a child that throws in the diff panel shows the soft message with Retry and Close there, while the conversation beside it goes on; Close closes the panel, and Retry draws it again", async () => {
    shell.throwing = ["diffPanel"];
    const { all, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect.element(panelIn(window).getByText(text("fault.diffPanel"))).toBeVisible();
    await expect
      .element(panelIn(window).getByRole("button", { name: text("fault.retry") }))
      .toBeVisible();
    await sendIn(window, await commands.recordedMessage());
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((turn) => turn.end !== null),
    );
    await expect.poll(() => all("[data-turn][data-state=ended]").length).toBe(2);
    await panelIn(window)
      .getByRole("button", { name: text("fault.close") })
      .click();
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toBeVisible();

    await changesCardIn(window, "1 file changed")
      .getByRole("button", { name: text("session.changes.show") })
      .click();
    await expect.element(panelIn(window).getByText(text("fault.diffPanel"))).toBeVisible();
    shell.throwing.splice(0);
    await panelIn(window)
      .getByRole("button", { name: text("fault.retry") })
      .click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true"]);
  });
});

// The recording of a command in the background that outlives its Turn: a message answered while
// it runs, its end, and the Turn the Harness then starts by itself.
const backgroundCommand = "background-command-finished";

const taskRowsIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-kind=BackgroundTask]").map((element) => ({
    state: element.getAttribute("data-state"),
    spinning: element.querySelector("[data-slot=spinner]") !== null,
    text: element.textContent,
    visible: element.checkVisibility(),
  }));

const backgroundTaskIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.find((item) => item.content._tag === "BackgroundTask");

const reportedBackLineFor = (saved: { readonly turns: ReadonlyArray<Turn> }, place: number) =>
  text("session.reportedBack.command", { duration: workedDurationOf(saved.turns[place]) });

describe("a command in the background", () => {
  it("keeps its row in sight under its folded Turn with a spinner, in the place of its tool call, and shows its end there when the command ends", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundCommand });
    const [first = "", second = ""] = await commands.recordedMessages(backgroundCommand);
    await sendIn(window, first);

    const afterTheTurn = await playUntil(turnEnded);

    // The Turn's only work is the command, which stays in sight below the Turn's line.
    await expect
      .element(turnIn(window).getByText(workedLineFor(afterTheTurn), { exact: true }))
      .toBeVisible();
    await expect
      .poll(() => taskRowsIn(all))
      .toEqual([
        {
          state: "running",
          spinning: true,
          text: `Run sleep 8 in background${text("session.task.command")}${text("session.task.running")}`,
          visible: true,
        },
      ]);
    expect(all("[data-kind=ToolCall]")).toHaveLength(0);

    await sendIn(window, second);
    await playUntil(
      (saved) =>
        saved.turns.length === 3 &&
        allTurnsEnded(saved) &&
        backgroundTaskIn(saved) !== undefined &&
        backgroundTaskIn(saved)?.closing !== null,
    );

    await expect
      .poll(() => taskRowsIn(all))
      .toEqual([
        {
          state: "completed",
          spinning: false,
          text: `Run sleep 8 in background${text("session.task.ranFor", {
            kind: text("session.task.command"),
            duration: text("duration.seconds", { seconds: "8" }),
          })}`,
          visible: true,
        },
      ]);
    await window.getByRole("button", { name: /^Run sleep 8 in background/u }).click();
    await expect
      .element(
        window.getByText('Background command "Run sleep 8 in background" completed (exit code 0)'),
      )
      .toBeVisible();
    expect(all("[data-kind=BackgroundTask] pre").map((shown) => shown.textContent)).toEqual([
      "sleep 8",
      'Background command "Run sleep 8 in background" completed (exit code 0)',
    ]);
  });

  it("sends a message while only the command runs, and it is answered", async () => {
    const { playUntil, window } = await sessionInWindow({ recording: backgroundCommand });
    const [first = "", second = ""] = await commands.recordedMessages(backgroundCommand);
    await sendIn(window, first);
    await playUntil(turnEnded);
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();
    await expect.element(sendButtonIn(window)).toBeVisible();

    await sendIn(window, second);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect.element(regionIn(window).getByText(second)).toBeVisible();
    await expect.element(regionIn(window).getByText("meanwhile", { exact: true })).toBeVisible();
  });

  it("folds the Turn the Harness starts when the command ends behind a line that says a background command finished, with no message of the user's before it", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundCommand });
    const [first = "", second = ""] = await commands.recordedMessages(backgroundCommand);
    await sendIn(window, first);
    await playUntil(turnEnded);
    await sendIn(window, second);

    const finished = await playUntil((saved) => saved.turns.length === 3 && allTurnsEnded(saved));

    // The recording's Turn holds no work beside its answer, so the line opens nothing.
    await expect
      .element(turnIn(window).getByText(reportedBackLineFor(finished, 2), { exact: true }))
      .toBeVisible();
    await expect
      .element(regionIn(window).getByText(/^The background `?sleep 8`? finished/u))
      .toBeVisible();
    await expect.poll(() => all("[data-align=end]").length).toBe(2);
    expect(all("[data-turn]").at(-1)?.previousElementSibling?.getAttribute("data-turn")).not.toBe(
      null,
    );
  });

  it("reads cut off after a restart of the Host that ended it", async () => {
    const { all, host, playUntil, window } = await sessionInWindow({
      recording: backgroundCommand,
    });
    await sendIn(window, (await commands.recordedMessages(backgroundCommand))[0] ?? "");
    const afterTheTurn = await playUntil(turnEnded);
    await expect.poll(() => taskRowsIn(all).map((row) => row.state)).toEqual(["running"]);

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder, port: host.port, access: host.access });
    const again = openWindow();
    await expect
      .element(again.window.getByText(workedLineFor(afterTheTurn), { exact: true }))
      .toBeVisible();

    await expect
      .poll(() => taskRowsIn(again.all).map((row) => [row.state, row.text, row.visible]))
      .toEqual([
        [
          "cancelled",
          `Run sleep 8 in background${text("session.task.command")}${text("session.task.cutOff")}`,
          true,
        ],
      ]);
  });
});

// The recording of two commands in the background that the user stops: the first Turn starts
// them and asks to write a file under "Ask for approval", and so does the second; then each
// command is stopped while no Turn runs.
const backgroundTaskStopped = "background-task-stopped";
// The recording of a Turn stopped while a subagent and a command it started run in the background,
// and a message after it.
const backgroundTurnStopped = "background-turn-stopped";

const tasksDockIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.backgroundTasks") });

// The head of the docked list, which folds and opens it; it comes before every Stop.
const tasksDockLineIn = (window: FrameLocator) => tasksDockIn(window).getByRole("button").first();

/**
 * The rows of the opened list of Background Tasks, each as its state and the texts it shows
 * after its icon.
 */
const tasksListedIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-background-task]").map((row) =>
    [
      row.getAttribute("data-background-task"),
      ...[...row.children].slice(1).map((part) => part.textContent),
    ].join(" | "),
  );

const openTasksIn = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items.filter((item) => item.content._tag === "BackgroundTask" && item.closing === null);

/** Plays the recording of the stopped tasks through its two Turns; both commands run on. */
const throughBothTurns = async (
  window: FrameLocator,
  playUntil: ReturnType<typeof playUntilIn>,
) => {
  const [first = "", second = ""] = await commands.recordedMessages(backgroundTaskStopped);
  await sendIn(window, first);
  await playUntil(requestWaiting);
  await buttonIn(window, "session.request.allow").click();
  await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 2);
  await sendIn(window, second);
  await playUntil((saved) => saved.turns.length === 2 && requestWaiting(saved));
  await buttonIn(window, "session.request.allow").click();
  return playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
};

describe("the list of background tasks above the message box", () => {
  it("every picker is open while only tasks run; a message after a Permission Mode change is refused with its reason, stays in the box, and is sent once the mode is back", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: backgroundTaskStopped,
    });
    const [first = "", second = ""] = await commands.recordedMessages(backgroundTaskStopped);
    await sendIn(window, first);
    await playUntil(requestWaiting);
    await buttonIn(window, "session.request.allow").click();
    await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 2);

    await expect.element(tasksDockIn(window)).toBeVisible();
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();
    await expect.element(pickerIn(window, text("session.model"))).toBeEnabled();
    await expect.element(pickerIn(window, text("session.thinkingLevel"))).toBeEnabled();
    await expect.element(permissionModeIn(window)).toBeEnabled();
    await expect.element(planSwitchIn(window)).toBeEnabled();
    const { name } = await harnessOf(host);
    await expect
      .element(messageBoxIn(window))
      .toHaveAttribute(
        "placeholder",
        text("session.messageBox.placeholderWithSlashCommands", { harness: name }),
      );
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.fullAccess"));
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    await expect
      .poll(async () => (await settingsOfSession(host, sessionId()))?.permissionMode)
      .toBe("fullAccess");
    await messageBoxIn(window).fill(second);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.backgroundTasksRunning"));
    await expect.element(messageBoxIn(window)).toHaveValue(second);
    const refused = await savedSession(host, sessionId());
    expect(refused?.items.filter((item) => item.content._tag === "UserMessage")).toHaveLength(1);

    await pickIn(window, permissionModeIn(window), text("session.permissionMode.askForApproval"));
    await expect
      .element(permissionModeIn(window))
      .toHaveAccessibleName(modePicked("askForApproval"));
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await userEvent.click(messageBoxIn(window));
    await userEvent.keyboard("{Enter}");
    await playUntil((saved) => saved.turns.length === 2 && requestWaiting(saved));
    await buttonIn(window, "session.request.allow").click();
    const answered = await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    expect(answered.turns[1]?.end?.reason).toBe("completed");
    await expect.element(regionIn(window).getByText("ok", { exact: true })).toBeVisible();
    expect(openTasksIn(answered)).toHaveLength(2);
  });

  it("shows two tasks running once no Turn runs, with no Stop in the message box; opened, a row per task with Stop, and Stop all", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });

    const ended = await throughBothTurns(window, playUntil);

    expect(openTasksIn(ended)).toHaveLength(2);
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();
    await expect
      .element(tasksDockLineIn(window))
      .toHaveAccessibleName(text("session.backgroundTasks.running", { count: "2" }));
    await expect.element(tasksDockLineIn(window)).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(tasksDockIn(window).getByText(text("session.backgroundTasks.stopAll")))
      .not.toBeInTheDocument();

    await tasksDockLineIn(window).click();

    await expect.element(tasksDockLineIn(window)).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(
        tasksDockIn(window).getByRole("button", { name: text("session.backgroundTasks.stopAll") }),
      )
      .toBeVisible();
    const kind = text("session.task.command");
    const stop = text("session.backgroundTasks.stop");
    await expect
      .poll(() => tasksListedIn(all).map((row) => row.replace(/ \| [\dhms ]+ \| /u, " | time | ")))
      .toEqual([
        `running | Sleep 301 seconds in background | ${kind} | time | ${stop}`,
        `running | Sleep 300 seconds in background | ${kind} | time | ${stop}`,
      ]);
    await expect
      .element(
        window.getByRole("button", {
          name: text("session.backgroundTasks.stopTask", {
            task: "Sleep 300 seconds in background",
          }),
        }),
      )
      .toBeVisible();
  });

  it("Stop on one task reads Stopping…, then it leaves the list, the line shows the other, and its row reads stopped", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });
    await throughBothTurns(window, playUntil);
    await tasksDockLineIn(window).click();

    await window
      .getByRole("button", {
        name: text("session.backgroundTasks.stopTask", { task: "Sleep 301 seconds in background" }),
      })
      .click();

    await expect
      .poll(() => tasksListedIn(all).map((row) => row.split(" | ")[0]))
      .toEqual(["stopping", "running"]);
    await expect
      .element(tasksDockIn(window).getByText(text("session.backgroundTasks.stopping")))
      .toBeVisible();
    await playUntil((saved) => openTasksIn(saved).length === 1);
    await expect
      .poll(() => tasksListedIn(all).map((row) => row.split(" ")[0]))
      .toEqual(["running"]);
    await tasksDockLineIn(window).click();
    await expect
      .element(tasksDockLineIn(window))
      .toHaveAccessibleName("Sleep 300 seconds in background");
    await expect
      .poll(() =>
        taskRowsIn(all).map((row) => [row.state, row.text?.endsWith(text("session.task.stopped"))]),
      )
      .toEqual([
        ["running", false],
        ["interrupted", true],
      ]);
    await expect
      .poll(() => all("[data-kind=BackgroundTask]")[1]?.textContent)
      .not.toContain(text("session.task.failed"));
  });

  it("Stop all empties the list, the line goes, and the Model stays open", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });
    await throughBothTurns(window, playUntil);
    await tasksDockLineIn(window).click();

    await tasksDockIn(window)
      .getByRole("button", { name: text("session.backgroundTasks.stopAll") })
      .click();

    await expect
      .poll(() => tasksListedIn(all).map((row) => row.split(" | ")[0]))
      .toEqual(["stopping", "stopping"]);
    await playUntil((saved) => openTasksIn(saved).length === 0);
    await expect.poll(() => tasksDockIn(window).query()).toBeNull();
    await expect
      .poll(() => taskRowsIn(all).map((row) => row.state))
      .toEqual(["interrupted", "interrupted"]);
    await expect.element(pickerIn(window, text("session.model"))).toBeEnabled();
  });

  it("Stop in the message box while a subagent and a command run ends them with the Turn: each row and the subagent's opened card read stopped, the list goes, and a message sent afterwards is answered", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTurnStopped });
    const [first = "", next = ""] = await commands.recordedMessages(backgroundTurnStopped);
    await sendIn(window, first);
    await playUntil((saved) => openTasksIn(saved).length === 2);
    await expect.element(tasksDockIn(window)).toBeVisible();

    await stopButtonIn(window).click();
    const stopped = await playUntil(
      (saved) => allTurnsEnded(saved) && openTasksIn(saved).length === 0,
    );

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    await expect.poll(() => tasksDockIn(window).query()).toBeNull();
    await expect
      .poll(() =>
        taskRowsIn(all).map((row) => [
          row.state,
          row.spinning,
          row.text?.endsWith(text("session.task.stopped")),
        ]),
      )
      .toEqual([
        ["interrupted", false, true],
        ["interrupted", false, true],
      ]);
    await expect
      .poll(() => all("[data-kind=BackgroundTask]")[1]?.textContent)
      .not.toContain(text("session.task.cutOff"));
    const subagentRow = turnIn(window).getByRole("button", { name: /^Run sleep 300 then reply/u });
    await subagentRow.click();
    await expect.element(subagentRow).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(subagentRow.getByText(text("session.task.stopped"), { exact: true }))
      .toBeVisible();

    await sendIn(window, next);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect.element(regionIn(window).getByText(next)).toBeVisible();
    await expect.element(regionIn(window).getByText("next", { exact: true })).toBeVisible();
    await expect.poll(() => tasksDockIn(window).query()).toBeNull();
  });
});

// The recordings of a todo list: kept with the tools that change one todo, unfinished at the
// end of its first Turn and done at the end of its second; and kept with the tool that writes
// the whole list.
const todoListTasks = "todo-list-tasks";
const todoListWhole = "todo-list-whole";
// The recording of a list of twelve todos, which the opened dock scrolls.
const todoListLong = "todo-list-long";

const dockIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.todoList") });

const dockLineIn = (window: FrameLocator) => dockIn(window).getByRole("button");

const newestTodos = (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
  saved.items
    .flatMap((item) => (item.content._tag === "TodoList" ? [item.content.todos] : []))
    .at(-1)
    ?.map((todo) => `${todo.text} ${todo.status}`) ?? [];

const todosDrawnIn = (all: (selector: string) => ReadonlyArray<Element>, selector: string) =>
  all(`${selector} [data-todo-status]`).map(
    (todo) => `${todo.getAttribute("data-todo-status")} ${todo.lastElementChild?.textContent}`,
  );

const inProgress = (todo: string, count: string) =>
  `${text("session.todo.inProgress")}${todo}${count}`;

const dockMarks = (all: (selector: string) => ReadonlyArray<Element>) => ({
  spinner: all("[data-todo-dock] > button [data-slot=spinner]").length,
  dot: all("[data-todo-dock] > button .lucide-circle-dot").length,
});

describe("the todo list in the session view", () => {
  it("docks the list above the message box as one line that follows the Turn: the current todo and how many are done change as the recording plays, with a spinner while the Turn runs and a dot once it has ended", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListTasks });
    await expect.poll(() => dockIn(window).query()).toBeNull();
    const [first = ""] = await commands.recordedMessages(todoListTasks);
    await sendIn(window, first);

    await playUntil((saved) => newestTodos(saved).includes("Write a.txt inProgress"));

    await expect.element(dockLineIn(window)).toHaveTextContent(inProgress("Write a.txt", "0 of 3"));
    await expect.element(dockLineIn(window)).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => dockMarks(all)).toEqual({ spinner: 1, dot: 0 });

    await playUntil(turnEnded);

    await expect.element(dockLineIn(window)).toHaveTextContent(inProgress("Write b.txt", "1 of 3"));
    await expect.poll(() => dockMarks(all)).toEqual({ spinner: 0, dot: 1 });
    // The dock stands right atop the message box.
    await expect
      .poll(() =>
        all("[data-todo-dock]")[0]?.nextElementSibling?.contains(all("textarea")[0] ?? null),
      )
      .toBe(true);
  });

  it("opens to Todo list and every todo, the done, the current and the open ones told apart, and folds again", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListTasks });
    const [first = ""] = await commands.recordedMessages(todoListTasks);
    await sendIn(window, first);
    await playUntil(turnEnded);

    await dockLineIn(window).click();

    await expect.element(dockLineIn(window)).toHaveAttribute("aria-expanded", "true");
    await expect.element(dockLineIn(window)).toHaveTextContent(`${text("session.todoList")}1 of 3`);
    await expect
      .poll(() => todosDrawnIn(all, "[data-todo-dock]"))
      .toEqual(["done Write a.txt", "inProgress Write b.txt", "open Write c.txt"]);
    await expect.element(dockIn(window).getByText(text("session.todo.done"))).toBeInTheDocument();
    await expect
      .element(dockIn(window).getByText(text("session.todo.inProgress")))
      .toBeInTheDocument();
    await expect.element(dockIn(window).getByText(text("session.todo.open"))).toBeInTheDocument();

    await dockLineIn(window).click();

    await expect.element(dockLineIn(window)).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => todosDrawnIn(all, "[data-todo-dock]")).toEqual([]);
  });

  it("scrolls the opened list when it is long", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListLong });
    await sendIn(window, await commands.recordedMessage(todoListLong));
    await playUntil(turnEnded);

    await dockLineIn(window).click();

    await expect.poll(() => todosDrawnIn(all, "[data-todo-dock]").length).toBe(12);
    const list = all("[data-todo-dock] ul")[0];
    expect(list === undefined ? 0 : list.scrollHeight - list.clientHeight).toBeGreaterThan(0);
    expect(list === undefined ? "" : getComputedStyle(list).overflowY).toBe("auto");
  });

  it("keeps an unfinished list after its Turn and after a reload, and the line goes once every todo is done", async () => {
    const { playUntil, reload, window } = await sessionInWindow({ recording: todoListTasks });
    const [first = "", second = ""] = await commands.recordedMessages(todoListTasks);
    await sendIn(window, first);
    await playUntil(turnEnded);
    await expect.element(dockLineIn(window)).toHaveTextContent(inProgress("Write b.txt", "1 of 3"));

    await reload();

    await expect.element(dockLineIn(window)).toHaveTextContent(inProgress("Write b.txt", "1 of 3"));
    await expect.element(dockLineIn(window)).toHaveAttribute("aria-expanded", "false");

    await sendIn(window, second);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect.poll(() => dockIn(window).query()).toBeNull();
  });

  it("shows Updated the todo list in the Turn's work, one row for updates in a row, which opens to the list as it stood", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListTasks });
    const [first = ""] = await commands.recordedMessages(todoListTasks);
    await sendIn(window, first);
    const finished = await playUntil(turnEnded);
    await window.getByRole("button", { name: workedLineFor(finished) }).click();

    const rows = window.getByRole("button", { name: text("session.todoList.updated") });
    await expect.poll(() => rows.elements().length).toBe(2);
    expect(finished.items.filter((item) => item.content._tag === "TodoList")).toHaveLength(6);

    await rows.first().click();
    await expect
      .poll(() => todosDrawnIn(all, "[data-kind=TodoList]"))
      .toEqual(["inProgress Write a.txt", "open Write b.txt", "open Write c.txt"]);
    await rows.last().click();
    await expect
      .poll(() => todosDrawnIn(all, "[data-kind=TodoList]"))
      .toEqual([
        "inProgress Write a.txt",
        "open Write b.txt",
        "open Write c.txt",
        "done Write a.txt",
        "inProgress Write b.txt",
        "open Write c.txt",
      ]);
  });

  it("keeps an opened row of updates in a row open as the next update joins it, now showing that one", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListTasks });
    const [first = ""] = await commands.recordedMessages(todoListTasks);
    await sendIn(window, first);
    await playUntil((saved) => newestTodos(saved).length === 3);
    const row = window.getByRole("button", { name: text("session.todoList.updated") });
    await expect.element(row).toBeVisible();
    await row.click();
    await expect
      .poll(() => todosDrawnIn(all, "[data-kind=TodoList]"))
      .toEqual(["open Write a.txt", "open Write b.txt", "open Write c.txt"]);

    await playUntil((saved) => newestTodos(saved).includes("Write a.txt inProgress"));

    await expect.element(row).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(() => todosDrawnIn(all, "[data-kind=TodoList]"))
      .toEqual(["inProgress Write a.txt", "open Write b.txt", "open Write c.txt"]);
  });

  it("follows a list the Harness writes whole and goes once every todo is done; a Session without a todo list docks none", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: todoListWhole });
    await sendIn(window, await commands.recordedMessage(todoListWhole));

    await playUntil((saved) => newestTodos(saved).includes("Write b.txt inProgress"));
    await expect.element(dockLineIn(window)).toHaveTextContent(inProgress("Write b.txt", "1 of 3"));
    const finished = await playUntil(turnEnded);

    await expect.poll(() => dockIn(window).query()).toBeNull();
    await window.getByRole("button", { name: workedLineFor(finished) }).click();
    await expect.poll(() => all("[data-kind=TodoList]").length).toBe(4);

    const plain = await sessionInWindow();
    await sendIn(plain.window, await commands.recordedMessage());
    await plain.playUntil(turnEnded);
    await expect.element(answerIn(plain.window)).toBeVisible();
    await expect.poll(() => dockIn(plain.window).query()).toBeNull();
  });
});

// The recording of a subagent in the background that outlives its Turn and asks to write a file
// while no Turn runs, allowed; and the same with the main agent's request allowed and the
// subagent's stopped from its card.
const backgroundSubagentAsking = "background-subagent-request";
const backgroundSubagentStopped = "background-subagent-request-stopped";
// The recording of a subagent, a watch and a workflow run in the background, each stopped.
const eachKindStopped = "background-tasks-of-each-kind-stopped";

const subagentsToolCallsIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-kind=BackgroundTask] [data-kind=ToolCall]").map(
    (row) => row.querySelector("span.font-medium")?.textContent,
  );

const subagentToolCallSaved =
  (tool: string) => (saved: { readonly items: ReadonlyArray<SessionItem> }) =>
    saved.items.some(
      (item) =>
        item.subagent !== null && item.content._tag === "ToolCall" && item.content.tool === tool,
    );

describe("a subagent in the background", () => {
  it("opened while its Turn runs, its row stays opened as that Turn ends and shows its own rows as they arrive while no Turn runs; its permission card shows then, Allow lets it go on, and the Turn after it shows behind a line that says a subagent reported back", async () => {
    const { all, playUntil, window } = await sessionInWindow({
      recording: backgroundSubagentAsking,
    });
    await sendIn(window, (await commands.recordedMessages(backgroundSubagentAsking))[0] ?? "");
    const started = await playUntil((saved) => backgroundTaskIn(saved) !== undefined);
    expect(turnEnded(started)).toBe(false);
    await expect
      .poll(() =>
        taskRowsIn(all).map((row) => [row.state, row.text?.startsWith("Sleep then write a.txt")]),
      )
      .toEqual([["running", true]]);
    const taskRow = turnIn(window).getByRole("button", { name: /^Sleep then write a\.txt/u });
    await taskRow.click();
    await expect.element(taskRow).toHaveAttribute("aria-expanded", "true");
    await playUntil(turnEnded);
    await expect.element(taskRow).toHaveAttribute("aria-expanded", "true");

    await playUntil(subagentToolCallSaved("Bash"));
    await expect.poll(() => subagentsToolCallsIn(all)).toEqual(["Bash"]);
    const asked = await playUntil(requestWaiting);

    expect(allTurnsEnded(asked)).toBe(true);
    await expect
      .element(
        requestCardIn(window).getByText(
          text("session.subagent", { task: "Sleep then write a.txt" }),
        ),
      )
      .toBeVisible();
    await buttonIn(window, "session.request.allow").click();
    const after = await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect
      .element(
        turnIn(window).getByText(
          text("session.reportedBack.subagent", { duration: workedDurationOf(after.turns[1]) }),
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect.poll(() => subagentsToolCallsIn(all)).toEqual(["Bash", "Write"]);
    await expect.poll(() => taskRowsIn(all).map((row) => row.state)).toEqual(["completed"]);
  });

  it("Stop on the card of the request a subagent opens while no Turn runs stops that subagent alone", async () => {
    const { all, playUntil, window } = await sessionInWindow({
      recording: backgroundSubagentStopped,
    });
    await sendIn(window, (await commands.recordedMessages(backgroundSubagentStopped))[0] ?? "");
    await playUntil(requestWaiting);
    await expect
      .element(
        requestCardIn(window).getByText(
          text("session.subagent", { task: "Sleep then write a.txt" }),
        ),
      )
      .not.toBeInTheDocument();
    await buttonIn(window, "session.request.allow").click();
    const ended = await playUntil(turnEnded);
    expect(ended.turns[0]?.end?.reason).toBe("completed");
    await expect.poll(() => taskRowsIn(all).map((row) => row.state)).toEqual(["running"]);

    const asked = await playUntil(requestWaiting);
    expect(allTurnsEnded(asked)).toBe(true);
    await expect
      .element(
        requestCardIn(window).getByText(
          text("session.subagent", { task: "Sleep then write a.txt" }),
        ),
      )
      .toBeVisible();
    await requestCardIn(window)
      .getByRole("button", { name: text("session.stop") })
      .click();
    const taskStopped = await playUntil(
      (saved) => openTasksIn(saved).length === 0 && saved.turns.length === 2,
    );

    expect(taskStopped.turns[0]?.end?.reason).toBe("completed");
    expect(taskStopped.turns[1]?.harnessStarted?.task).toBe(backgroundTaskIn(taskStopped)?.id);
    await expect
      .poll(() =>
        taskRowsIn(all).map((row) => [row.state, row.text?.endsWith(text("session.task.stopped"))]),
      )
      .toEqual([["interrupted", true]]);
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
  });
});

describe("the list of background tasks, with each kind", () => {
  it("shows a subagent, a watch and a workflow run each with its icon and words, and Stop stops each", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: eachKindStopped });
    await sendIn(window, (await commands.recordedMessages(eachKindStopped))[0] ?? "");
    await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 3);
    await tasksDockLineIn(window).click();
    const stop = text("session.backgroundTasks.stop");

    await expect
      .poll(() => tasksListedIn(all).map((row) => row.replace(/ \| [\dhms ]+ \| /u, " | time | ")))
      .toEqual([
        `running | Run sleep 300 then reply done | ${text("session.task.subagent")} | time | ${stop}`,
        `running | quiet watch | ${text("session.task.watch")} | time | ${stop}`,
        `running | One slow agent | ${text("session.task.workflowRun")} | time | ${stop}`,
      ]);
    await expect
      .poll(() =>
        all("[data-background-task] > svg").map((icon) =>
          [...icon.classList].find((name) => name.startsWith("lucide-")),
        ),
      )
      .toEqual(["lucide-bot", "lucide-eye", "lucide-workflow"]);
    for (const [place, title] of [
      "Run sleep 300 then reply done",
      "quiet watch",
      "One slow agent",
    ].entries()) {
      await window
        .getByRole("button", { name: text("session.backgroundTasks.stopTask", { task: title }) })
        .click();
      await playUntil((saved) => openTasksIn(saved).length === 2 - place && allTurnsEnded(saved));
      if (place < 2) {
        await expect.poll(() => tasksListedIn(all).some((row) => row.includes(title))).toBe(false);
      }
    }

    await expect.poll(() => tasksDockIn(window).query()).toBeNull();
    await expect
      .poll(() => taskRowsIn(all).map((row) => row.state))
      .toEqual(["interrupted", "interrupted", "interrupted"]);
  });
});

describe("the fault boundary of a Background Task's card", () => {
  it("a child that throws in an opened task card shows the soft message with Retry in the card, while the Session goes on; Retry draws the card's work again", async () => {
    shell.throwing = ["taskCard"];
    const { playUntil, window } = await sessionInWindow({ recording: backgroundCommand });
    const [first = "", second = ""] = await commands.recordedMessages(backgroundCommand);
    await sendIn(window, first);
    await playUntil(turnEnded);
    await turnIn(window)
      .getByRole("button", { name: /^Run sleep 8 in background/u })
      .click();

    const card = turnIn(window);
    await expect.element(card.getByText(text("fault.taskCard"))).toBeVisible();
    await sendIn(window, second);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    await expect.element(regionIn(window).getByText("meanwhile", { exact: true })).toBeVisible();

    shell.throwing.splice(0);
    await card.getByRole("button", { name: text("fault.retry") }).click();
    await expect.element(card.getByText("sleep 8", { exact: true })).toBeVisible();
  });
});

// The recordings of the real Claude Code shown an image of a red circle: with a question, and
// alone.
const imageDescribed = "image-described";
const imageAlone = "image-alone";

type ImageFile = FileHanded & { readonly type: string };

const imageFilesOf = async (recording: string): Promise<ReadonlyArray<ImageFile>> =>
  (await commands.recordedImages(recording)).map(({ base64, type }, place) => ({
    name: `picture-${place + 1}.png`,
    type,
    bytes: Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
  }));

const pickFiles = (view: Window | null, files: ReadonlyArray<ImageFile>) => {
  const picker = view?.document.querySelector<HTMLInputElement>("input[type=file]");
  if (picker === null || picker === undefined) {
    throw new Error("The page has no file picker.");
  }
  picker.files = dataCarrying(files).files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
};

const attachButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.attach") });

const thumbnailsIn = (view: Window | null) =>
  [
    ...(view?.document.querySelectorAll<HTMLElement>(
      `[aria-label="${text("session.attached")}"] li`,
    ) ?? []),
  ].map((thumbnail) => thumbnail.dataset["state"] ?? "");

/**
 * Has the page's requests that store an image wait until the test lets them go, or fail as a
 * Host that cannot be reached.
 */
const holdStoring = (view: Window | null, how: "wait" | "fail") => {
  const letGo = Promise.withResolvers<void>();
  if (view !== null) {
    const fetchOfThePage = view.fetch.bind(view);
    view.fetch = async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/images")) {
        if (how === "fail") {
          throw new TypeError("Failed to fetch");
        }
        await letGo.promise;
      }
      return fetchOfThePage(input, init);
    };
  }
  return letGo.resolve;
};

const messageImagesIn = (view: Window | null) =>
  [
    ...(view?.document.querySelectorAll<HTMLImageElement>(
      "[data-kind=UserMessage] img[data-image-id]",
    ) ?? []),
  ].filter((image) => image.complete && image.naturalWidth > 0);

describe("images", () => {
  it("shows images picked through + as thumbnails, each stored on the Host, and removes one with its control", async () => {
    const { all, host, view, window } = await sessionInWindow({ recording: imageDescribed });
    const [circle] = await imageFilesOf(imageDescribed);
    if (circle === undefined) {
      throw new Error("The recording holds no image.");
    }

    const picker = view()?.document.querySelector<HTMLInputElement>("input[type=file]");
    let pickerOpened = 0;
    if (picker !== null && picker !== undefined) {
      picker.click = () => {
        pickerOpened += 1;
      };
    }
    await attachButtonIn(window).click();
    expect(pickerOpened).toBe(1);
    expect(picker?.multiple).toBe(true);
    expect(picker?.accept).toBe("image/png,image/jpeg,image/gif,image/webp");
    pickFiles(view(), [circle, { ...circle, name: "second.png" }]);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await window
      .getByRole("button", { name: text("session.attached.remove", { name: "second.png" }) })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    expect(
      all(`[aria-label="${text("session.attached")}"] img`).map((image) =>
        image.getAttribute("alt"),
      ),
    ).toEqual([circle.name]);
    expect(host.access).not.toBe("");
    expect(all(`img[src*="${host.access}"]`)).toEqual([]);
  });

  it("does not attach a file that is no image, and says why above the message box", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });

    pickFiles(view(), [
      { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
    ]);

    await expect
      .element(
        window.getByText(
          text("session.image.notAttached", {
            name: "notes.png",
            reason: text("session.image.typeNotTaken"),
          }),
        ),
      )
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("holds Send while an image is on its way to the Host, and lets it go once it is stored", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const files = await imageFilesOf(imageDescribed);
    const letGo = holdStoring(view(), "wait");

    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), files);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);
    await expect.element(sendButtonIn(window)).toBeDisabled();
    letGo();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("stores the images of a second pick made while the first is on its way, and both", async () => {
    const { view } = await sessionInWindow({ recording: imageDescribed });
    const [circle] = await imageFilesOf(imageDescribed);
    if (circle === undefined) {
      throw new Error("The recording holds no image.");
    }
    const letGo = holdStoring(view(), "wait");

    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);
    pickFiles(view(), [{ ...circle, name: "second.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading", "Uploading"]);
    letGo();

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
  });

  it("holds Send while an image failed to reach the Host, shows why, and lets it go once that image is removed", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const files = await imageFilesOf(imageDescribed);
    holdStoring(view(), "fail");

    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), files);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Failed"]);
    await expect
      .element(
        window.getByRole("alert").getByText(
          text("session.attached.failed", {
            name: files[0]?.name ?? "",
            reason: text("session.image.unreachable"),
          }),
        ),
      )
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(sendButtonIn(window)).toBeDisabled();
    await window
      .getByRole("button", {
        name: text("session.attached.remove", { name: files[0]?.name ?? "" }),
      })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("sends the message with its image, shows the image above the bubble, also after a reload, and the Harness's answer", async () => {
    const { all, playUntil, reload, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const files = await imageFilesOf(imageDescribed);
    pickFiles(view(), files);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendIn(window, await commands.recordedMessage(imageDescribed));

    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const message = userMessagesIn(saved)[0];
    const images = message?.content._tag === "UserMessage" ? message.content.images : [];
    expect(images.map(({ type }) => type)).toEqual(["image/png"]);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    expect(messageImagesIn(view())[0]?.getAttribute("src")).toMatch(/^blob:/u);
    expect(all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(1);
    await expect
      .element(regionIn(window).getByText("A solid red circle on a plain white background."))
      .toBeVisible();

    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(1);
  });

  it("sends a message of an image alone, which has no bubble, also after a reload", async () => {
    const { all, playUntil, reload, view, window } = await sessionInWindow({
      recording: imageAlone,
    });
    pickFiles(view(), await imageFilesOf(imageAlone));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendButtonIn(window).click();

    await playUntil(turnEnded);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toEqual([]);
    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toEqual([]);
  });

  it("shows no + where the Harness takes no images", async () => {
    const { window } = await sessionInWindow({ withoutCapabilities: true });

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => attachButtonIn(window).query()).toBeNull();
  });
});

const imageIntoTurn = "image-into-turn";

/** Whether the page took the paste in place of the browser. */
const pasteInto = (view: Window | null, data: DataTransfer) => {
  const box = view?.document.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${text("session.messageBox")}"]`,
  );
  if (box === null || box === undefined || view === null) {
    throw new Error("The page has no message box.");
  }
  const paste = new ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
  });
  box.dispatchEvent(paste);
  return paste.defaultPrevented;
};

/**
 * Whether the page let the drop happen there, and whether it took the drop in place of opening
 * the files.
 */
const dropOnto = (view: Window | null, target: Element | null | undefined, data: DataTransfer) => {
  if (view === null || target === null || target === undefined) {
    throw new Error("The page has no such place to drop onto.");
  }
  const over = new DragEvent("dragover", {
    dataTransfer: data,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(over);
  const drop = new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
  target.dispatchEvent(drop);
  return { allowed: over.defaultPrevented, taken: drop.defaultPrevented };
};

const pngFileOfSize = (name: string, size: number): ImageFile => ({
  name,
  type: "image/png",
  bytes: pngOfSize(size),
});

const notAttachedText = (
  name: string,
  reason:
    | "session.image.typeNotTaken"
    | "session.image.tooLarge"
    | "session.image.tooMany"
    | "session.image.tooLargeTogether"
    | "session.image.imagesNotTaken",
) => text("session.image.notAttached", { name, reason: text(reason) });

const theCircle = async (recording = imageDescribed) => {
  const [circle] = await imageFilesOf(recording);
  if (circle === undefined) {
    throw new Error("The recording holds no image.");
  }
  return circle;
};

describe("images by paste and by drop", () => {
  it("attaches an image pasted into the message box in place of the paste, and leaves the text of a paste to the page, which pastes it as before, also beside an image", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();

    const textTaken = pasteInto(view(), dataCarrying([], "Just words."));
    const imageTaken = pasteInto(view(), dataCarrying([circle]));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    const bothTaken = pasteInto(
      view(),
      dataCarrying([{ ...circle, name: "beside.png" }], "Words beside it."),
    );

    expect(textTaken).toBe(false);
    expect(imageTaken).toBe(true);
    expect(bothTaken).toBe(false);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
  });

  it("says why a dropped file is not attached above the request card that stands in the message box's place", async () => {
    const { playUntil, view, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();

    const dropped = dropOnto(
      view(),
      view()?.document.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([
        { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
      ]),
    );

    expect(dropped.taken).toBe(true);
    await expect
      .element(window.getByText(notAttachedText("notes.png", "session.image.typeNotTaken")))
      .toBeVisible();
    await expect.element(requestCardIn(window)).toBeVisible();
  });

  it("attaches image files dropped onto the main area, onto the Session's items and onto the message box, and the page opens none of them in its place", async () => {
    const { view } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();
    const doc = view()?.document;

    const onItems = dropOnto(
      view(),
      doc?.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([circle]),
    );
    const onBox = dropOnto(
      view(),
      doc?.querySelector(`textarea[aria-label="${text("session.messageBox")}"]`),
      dataCarrying([{ ...circle, name: "second.png" }]),
    );
    const ofText = dropOnto(
      view(),
      doc?.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([], "Just words."),
    );

    expect(onItems).toEqual({ allowed: true, taken: true });
    expect(onBox).toEqual({ allowed: true, taken: true });
    expect(ofText).toEqual({ allowed: false, taken: false });
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
  });

  it("refuses a pasted and a dropped image where the Harness takes no images, with why above the message box", async () => {
    const { view, window } = await sessionInWindow({ withoutCapabilities: true });
    const circle = await theCircle();

    pasteInto(view(), dataCarrying([circle]));
    await expect
      .element(window.getByText(notAttachedText(circle.name, "session.image.imagesNotTaken")))
      .toBeVisible();
    const dropped = dropOnto(
      view(),
      view()?.document.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([{ ...circle, name: "dropped.png" }]),
    );

    expect(dropped.taken).toBe(true);
    await expect
      .element(window.getByText(notAttachedText("dropped.png", "session.image.imagesNotTaken")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });
});

describe("the refusals of a file, above the message box", () => {
  it("refuses a file of a wrong type and one past 10 MiB, each with its reason, and attaches neither", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });

    pickFiles(view(), [
      { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
      pngFileOfSize("huge.png", 10 * 1024 * 1024 + 1),
    ]);

    await expect
      .element(window.getByText(notAttachedText("notes.png", "session.image.typeNotTaken")))
      .toBeVisible();
    await expect
      .element(window.getByText(notAttachedText("huge.png", "session.image.tooLarge")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("refuses a 21st image, and images past 80 MiB together, each with its reason, and attaches neither", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();
    holdStoring(view(), "wait");

    pickFiles(
      view(),
      Array.from({ length: 20 }, (_, place) => ({ ...circle, name: `picture-${place + 1}.png` })),
    );
    await expect.poll(() => thumbnailsIn(view()).length).toBe(20);
    pasteInto(view(), dataCarrying([{ ...circle, name: "picture-21.png" }]));

    await expect
      .element(window.getByText(notAttachedText("picture-21.png", "session.image.tooMany")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toHaveLength(20);

    const { view: second, window: secondWindow } = await sessionInWindow({
      recording: imageDescribed,
    });
    holdStoring(second(), "wait");
    pickFiles(
      second(),
      Array.from({ length: 8 }, (_, place) =>
        pngFileOfSize(`large-${place + 1}.png`, 10 * 1024 * 1024),
      ),
    );
    await expect.poll(() => thumbnailsIn(second()).length).toBe(8);
    pickFiles(second(), [circle]);

    await expect
      .element(
        secondWindow.getByText(notAttachedText(circle.name, "session.image.tooLargeTogether")),
      )
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(second())).toHaveLength(8);
  });
});

describe("attached images and the Session", () => {
  it("keeps the attached images with the Session across a switch to another Session and back", async () => {
    const { address, host, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    const attachedIn = sessionId();
    await startSessions(host, [site]);
    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(attachedIn);
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await rowOfProject(window, "app").click();

    await expect.poll(() => sessionIdIn(address())).toBe(attachedIn);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(window.getByRole("img", { name: circle.name })).toBeVisible();
  });

  it("sends an image into a running Turn as text goes in, shows it with its message, and the Model's answer to it", async () => {
    const { all, playUntil, view, window } = await sessionInWindow({ recording: imageIntoTurn });
    const [first = "", second = ""] = await commands.recordedMessages(imageIntoTurn);
    await sendIn(window, first);
    await playUntil(toolRunning);
    await expect.element(window.getByRole("button", { name: text("session.stop") })).toBeVisible();

    pickFiles(view(), await imageFilesOf(imageIntoTurn));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await sendIn(window, second);

    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const messages = userMessagesIn(saved);
    expect(saved.turns).toHaveLength(1);
    expect(
      messages.map((item) =>
        item.content._tag === "UserMessage"
          ? [item.turnId, item.content.images.map(({ type }) => type)]
          : undefined,
      ),
    ).toEqual([
      [saved.turns[0]?.id, []],
      [saved.turns[0]?.id, ["image/png"]],
    ]);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(2);
    await expect
      .element(regionIn(window).getByText(/A solid red circle on a white background\./u))
      .toBeVisible();
  });
});

/** Has the page's database refuse every write, so that only the journal can keep a change. */
const refuseRecords = (view: Window | null) => {
  const page: (Window & typeof globalThis) | undefined =
    view === null ? undefined : Object.assign(view);
  if (page !== undefined) {
    page.IDBObjectStore.prototype.put = () => {
      throw new DOMException("The disk is full.", "QuotaExceededError");
    };
  }
};

const hidePage = (view: Window | null) => {
  if (view !== null) {
    Object.defineProperty(view.document, "visibilityState", { get: () => "hidden" });
    view.document.dispatchEvent(new Event("visibilitychange"));
  }
};

/** The one draft kept of the Session, each image by its name and its stored file. */
const draftKeptOf = async (sessionId: string) => {
  const [kept, ...others] = await draftsKeptOf(sessionId);
  return kept === undefined || others.length > 0
    ? undefined
    : {
        text: kept.draft.text,
        images: kept.draft.images.map(({ image, name }) => [name, image.id]),
      };
};

/** How many files stand in the page's picker, which it empties once it has taken them. */
const filesInPicker = (view: Window | null) =>
  view?.document.querySelector<HTMLInputElement>("input[type=file]")?.files?.length;

/** Counts from now on the picked files whose first bytes the page reads, and its uploads. */
const countReadsAndUploads = (view: Window | null) => {
  const slices = vi.spyOn(Blob.prototype, "slice");
  const requests = view === null ? undefined : vi.spyOn(view, "fetch");
  return () => ({
    reads: slices.mock.calls.length,
    uploads: requests?.mock.calls.filter(([, init]) => init?.method === "POST").length,
  });
};

describe("unsent text and attached images after a reload", () => {
  it("are in the message box again, each of two Sessions with its own, and the record holds an image's id and none of its bytes", async () => {
    const { all, inApp, inSite, reload, view, window } = await twoSessionsInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await messageBoxIn(window).fill("What I keep for app");
    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => imagesKeptOf(inApp)).toHaveLength(1);
    await expect.poll(() => draftsKeptOf(inSite)).toHaveLength(1);

    await reload();

    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
    await expect
      .poll(() => all(`img[alt="${circle.name}"]`).map((picture) => picture.getAttribute("src")))
      .toEqual([expect.stringMatching(/^blob:/u)]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("an image attached before the reload is sent with the message, and neither is in the message box after another", async () => {
    const { playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    await reload();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendButtonIn(window).click();

    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const [message] = userMessagesIn(saved);
    expect(message?.content._tag === "UserMessage" ? message.content.images : []).toHaveLength(1);
    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("typing or attaching while the database is still read keeps the other half of what was kept", async () => {
    const { reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    await messageBoxIn(window).fill("Kept before");
    pickFiles(view(), [circle]);
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [image = ""] = await imagesKeptOf(sessionId());

    const letTyped = await holdDatabase();
    await reload();
    await messageBoxIn(window).fill("Typed meanwhile");
    await letTyped();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("Typed meanwhile");
    await expect
      .poll(() => draftKeptOf(sessionId()))
      .toEqual({ text: "Typed meanwhile", images: [[circle.name, image]] });

    const letAttached = await holdDatabase();
    await reload();
    await expect.element(attachButtonIn(window)).toBeVisible();
    const readsAndUploads = countReadsAndUploads(view());
    pickFiles(view(), [{ ...circle, name: "attached-meanwhile.png" }]);
    await expect.poll(() => filesInPicker(view())).toBe(0);
    await messageBoxIn(window).fill("Typed after the pick");
    await expect.element(messageBoxIn(window)).toHaveValue("Typed after the pick");
    expect(readsAndUploads()).toEqual({ reads: 0, uploads: 0 });
    expect(thumbnailsIn(view())).toEqual([]);
    await letAttached();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("Typed after the pick");
    expect(readsAndUploads()).toEqual({ reads: 1, uploads: 1 });
    await expect
      .poll(() => draftKeptOf(sessionId()))
      .toEqual({
        text: "Typed after the pick",
        images: [
          [circle.name, image],
          ["attached-meanwhile.png", expect.any(String)],
        ],
      });
  });

  it("a message sent while the database is still read waits, and goes with the image kept", async () => {
    const { all, playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const message = await commands.recordedMessage(imageDescribed);
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [image = ""] = await imagesKeptOf(sessionId());
    const letRead = await holdDatabase();
    await reload();

    await sendIn(window, message);

    await expect.element(sendButtonIn(window)).toBeDisabled();
    await expect.element(messageBoxIn(window)).toHaveValue(message);
    expect(all("[data-kind=UserMessage]")).toEqual([]);
    await letRead();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await sendButtonIn(window).click();
    const messages = userMessagesIn(await playUntil(turnEnded));
    expect(
      messages.map(({ content }) =>
        content._tag === "UserMessage" ? [content.text, content.images.map(({ id }) => id)] : [],
      ),
    ).toEqual([[message, [image]]]);
  });

  it.each([
    { how: "unloads", leave: () => {} },
    { how: "is hidden", leave: hidePage },
  ])("text typed just before the page $how comes from the journal", async ({ leave }) => {
    const { reload, sessionId, view, window } = await sessionInWindow();
    refuseRecords(view());
    await messageBoxIn(window).fill("The last words");
    leave(view());
    if (leave === hidePage) {
      expect(localStorage.getItem("dm-bench/unsent-journal")).toContain("The last words");
    }

    await reload();

    await expect.element(messageBoxIn(window)).toHaveValue("The last words");
    await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(1);
    await expect.poll(() => localStorage.getItem("dm-bench/unsent-journal")).toBeNull();
  });

  it("text handed back after a refusal is there again, and is in the journal at once", async () => {
    const { reload, view, window } = await sessionInWindow({ recording: null });
    refuseRecords(view());

    await sendIn(window, "Hello");

    await expect.element(window.getByRole("alert")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
    expect(localStorage.getItem("dm-bench/unsent-journal")).toContain("Hello");
    await reload();
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
  });

  it("nothing is left of a Session that another Client deletes", async () => {
    const { host, inApp, inSite, window } = await twoSessionsInWindow();
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await messageBoxIn(window).fill("What I keep for app");
    await expect.poll(() => draftsKeptOf(inApp)).toHaveLength(1);
    await expect.poll(() => draftsKeptOf(inSite)).toHaveLength(1);

    await askHost(host, (client) => client.DeleteSession({ sessionId: inSite }));

    await expect.poll(() => draftsKeptOf(inSite)).toEqual([]);
    await expect.poll(() => draftsKeptOf(inApp)).toHaveLength(1);
  });

  it("nothing is kept while the browser storage can be neither read nor written, and typing, attaching and sending work", async () => {
    shell.storageBreaks = true;
    const { playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    await messageBoxIn(window).fill("Kept in memory alone");
    await reload();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("");

    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await sendIn(window, await commands.recordedMessage(imageDescribed));

    const saved = await playUntil(turnEnded);
    expect(userMessagesIn(saved)).toHaveLength(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });

  it("an attached image that the Host no longer has says so in its place, and is removed with its control", async () => {
    const { host, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    pickFiles(view(), [circle]);
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [id = ""] = await imagesKeptOf(sessionId());
    await commands.removeStoredImage(host.dataFolder, id);

    await reload();

    const missing = window.getByRole("img", {
      name: text("session.message.imageNotShown", { reason: text("session.image.notFound") }),
    });
    await expect.element(missing).toBeVisible();
    await window
      .getByRole("button", { name: text("session.attached.remove", { name: circle.name }) })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });
});

const timesAsked = (name: string) => shell.requests.filter((sent) => sent === name).length;

/** Passes the page's wait for the Host's answer, up to its last moment and then to its end. */
const passTheWait = async (whileItLasts: () => void = () => {}) => {
  await expect.poll(() => shell.longTimers.size).toBe(1);
  await passTime(29_999);
  whileItLasts();
  await passTime(1);
};

/** Passes that wait while a request that went out is still to go out again, and a minute more. */
const passTheWaitUnconnected = async (whileItLasts?: () => void) => {
  await passTheWait(whileItLasts);
  await expect.poll(() => shell.longTimers.size).toBe(0);
  await passTime(60_000);
};

/** Has the page's connection closed, and waits until the page follows the Session on a new one. */
const loseConnection = async () => {
  const opened = timesAsked("OpenSession");
  shell.socket?.close();
  await expect.poll(() => timesAsked("OpenSession"), { timeout: 5000 }).toBeGreaterThan(opened);
};

/** Has the page lose its connection, and find no other one as it dials again. */
const cutOff = async (cut: () => Promise<void> | void = () => shell.socket?.close()) => {
  const { socket } = shell;
  shell.unreachable = true;
  await cut();
  await expect.poll(() => shell.socket !== socket, { timeout: 5000 }).toBe(true);
};

/** Has the next message handed to a connection already closing, with no other one to be had. */
const closeBeforeTheMessage = () => {
  shell.unreachable = true;
  shell.closeHeard = { after: "SendMessage" };
  shell.socket?.close();
};

/** Has the Host refuse the page's next message: its id is one the Host has a Receipt of. */
const sendUnderAUsedId = async (
  {
    host,
    sessionId,
    view,
    window,
  }: Pick<Awaited<ReturnType<typeof sessionInWindow>>, "host" | "sessionId" | "view" | "window">,
  words: string,
  key = "{Enter}",
) => {
  const usedId = ClientRequestId.make(crypto.randomUUID());
  await askHost(host, (client) =>
    client.RenameSession({ requestId: usedId, sessionId: sessionId(), title: "Tea notes" }),
  );
  await messageBoxIn(window).fill(words);
  const makesIds = view()?.crypto ?? expect.fail("The page has not loaded.");
  const once = () => {
    Reflect.deleteProperty(makesIds, "randomUUID");
    return usedId;
  };
  Reflect.defineProperty(makesIds, "randomUUID", { value: once, configurable: true });
  await userEvent.keyboard(key);
  await expect.poll(() => messagesSent().at(-1)?.id).toBe(usedId);
  return text("session.refused.itemIdTaken");
};

const expectHandedBack = async (
  window: FrameLocator,
  view: () => Window | null,
  items: () => ReadonlyArray<unknown>,
  refusal: string,
) => {
  await expect.element(window.getByRole("alert"), { timeout: 10_000 }).toHaveTextContent(refusal);
  await expect.element(messageBoxIn(window)).toHaveValue("Typed since\n\nWhat is this?");
  await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
  await expect.poll(items).toEqual([]);
};

const opacityOf = (bubble: HTMLElement | undefined) => {
  const [shape] = bubble?.querySelectorAll("[data-slot=bubble]") ?? [];
  return shape === undefined ? undefined : getComputedStyle(shape).opacity;
};

describe("a message on its way to the Host", () => {
  it("shows at once, with the message box and the Session's unsent text empty", async () => {
    const { items, sessionId, window } = await sessionInWindow();
    await messageBoxIn(window).fill("Hello");
    await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(1);
    shell.trouble = { name: "SendMessage", what: "lost", times: 1 };

    await userEvent.keyboard("{Enter}");

    await expect.poll(() => items().map((item) => item.text)).toEqual(["Hello"]);
    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("sending");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });

  it("stays as an ordinary message when its request went out and 30 s passed without an answer, its text not in the box, and the next message can be sent", async () => {
    const { host, items, reload, sessionId, window } = await sessionInWindow();
    shell.trouble = { name: "SendMessage", what: "lost", times: 1 };
    await sendIn(window, "Hello");
    await expect.poll(items).toHaveLength(1);
    const state = () => bubbleOf(items()[0]?.id)?.dataset["state"];
    await expect.poll(() => opacityOf(bubbleOf(items()[0]?.id))).toBe("0.7");

    await passTheWait(() => expect(state()).toBe("sending"));

    await expect.poll(state).toBe("saved");
    await expect.poll(() => opacityOf(bubbleOf(items()[0]?.id))).toBe("1");
    await expect.poll(() => items().map((item) => item.text)).toEqual(["Hello"]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(stopButtonIn(window)).not.toBeInTheDocument();
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);

    const next = await commands.recordedMessage();
    await sendIn(window, next);
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())))
      .toHaveLength(1);
    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect
      .poll(() => items().flatMap((item) => (item.side === "end" ? [item.text] : [])))
      .toEqual(["Hello", next]);

    await reload();
    await expect
      .poll(() => items().flatMap((item) => (item.side === "end" ? [item.text] : [])))
      .toEqual([next]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
  });

  it("is shown once when the Session Record holds it after the wait, and is never taken away meanwhile", async () => {
    const { host, items, sessionId, watchBubbles, window } = await sessionInWindow();
    shell.held = "Both";
    await sendIn(window, await commands.recordedMessage());
    await expect.poll(items).toHaveLength(1);
    const [{ id } = { id: undefined }] = items();
    const seen = watchBubbles();
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).map((one) => one.id))
      .toEqual([id]);
    await passTheWait();
    await expect.poll(() => bubbleOf(id)?.dataset["state"]).toBe("saved");

    letThrough();

    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect.poll(() => items().filter((item) => item.side === "end")).toHaveLength(1);
    expect(seen.every((bubbles) => bubbles.length === 1 && bubbles[0]?.endsWith(id ?? "?"))).toBe(
      true,
    );
    expect(messagesSent()).toHaveLength(1);
  });

  it("goes back to the message box after what was typed since when it could not be put on the connection for 30 s, with its images and a line that says so, and is there after a reload", async () => {
    const { host, items, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).fill("What is this?");
    closeBeforeTheMessage();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => items().filter((item) => item.side === "end")).toHaveLength(1);
    await messageBoxIn(window).fill("Typed since");

    await passTheWait(() => {
      expect(window.getByRole("alert").query()).toBeNull();
      expect(thumbnailsIn(view())).toEqual([]);
    });

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await expect.element(messageBoxIn(window)).toHaveValue("Typed since\n\nWhat is this?");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    const preview = () =>
      view()?.document.querySelector<HTMLImageElement>("form img[src^='blob:']");
    await expect.poll(() => preview()?.naturalWidth ?? 0).toBeGreaterThan(0);
    await expect.poll(items).toEqual([]);

    shell.unreachable = false;
    await reload();
    await expect.element(messageBoxIn(window)).toHaveValue("Typed since\n\nWhat is this?");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    expect((await savedSession(host, sessionId()))?.items).toEqual([]);
  });

  it("goes back to its own Session's box, with the line, when another Session is open meanwhile", async () => {
    const { items, window } = await twoSessionsInWindow();
    await messageBoxIn(window).fill("For site");
    closeBeforeTheMessage();
    await userEvent.keyboard("{Enter}");
    await expect.poll(items).toHaveLength(1);
    await switchTo(window, "app");
    await messageBoxIn(window).fill("For app");

    await passTheWait();

    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("For site");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await switchTo(window, "app");
    await expect.element(messageBoxIn(window)).toHaveValue("For app");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    { cut: "before the Host has it", what: "lost", heldBefore: 0 },
    { cut: "after the Host has it", what: "closesAfter", heldBefore: 1 },
  ] as const)(
    "goes out again under its id when the connection is lost $cut, and is one message",
    async ({ heldBefore, what }) => {
      const { host, items, playUntil, sessionId, window } = await sessionInWindow();
      shell.held = "Both";
      shell.trouble = { name: "SendMessage", what, times: 1 };
      const message = await commands.recordedMessage();
      await cutOff(async () => {
        await sendIn(window, message);
        await expect.poll(messagesSent).toHaveLength(1);
        if (what === "lost") {
          shell.socket?.close();
        }
      });
      await expect
        .poll(async () => userMessagesIn(await savedSession(host, sessionId())))
        .toHaveLength(heldBefore);
      expect(messagesSent()).toHaveLength(1);

      shell.unreachable = false;
      await expect.poll(messagesSent, { timeout: 10_000 }).toHaveLength(2);
      letThrough();

      const saved = await playUntil(turnEnded);
      const [first, again] = messagesSent();
      expect(first?.asked).toContain(JSON.stringify(message));
      expect(again).toEqual(first);
      expect(userMessagesIn(saved).map(({ id }) => id)).toEqual([first?.id]);
      await expect
        .poll(() => items().flatMap((item) => (item.side === "end" ? [item.text] : [])))
        .toEqual([message]);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("stays on its way when the connection closed right after it went out and is not back in 30 s, goes out three times at most, and is an ordinary message then", async () => {
    const { host, items, sessionId, window } = await sessionInWindow();
    shell.held = "Both";
    shell.trouble = { name: "SendMessage", what: "closesAfter", times: 9 };
    const message = await commands.recordedMessage();
    await cutOff(() => sendIn(window, message));
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).map(({ id }) => id))
      .toEqual([messagesSent()[0]?.id ?? "none sent"]);
    const state = () => bubbleOf(messagesSent()[0]?.id)?.dataset["state"];

    await passTheWaitUnconnected(() => expect(state()).toBe("sending"));

    await expect.poll(state).toBe("sending");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    expect(messagesSent()).toHaveLength(1);

    shell.unreachable = false;
    await expect.poll(messagesSent, { timeout: 10_000 }).toHaveLength(3);
    await loseConnection();
    await expect.poll(state).toBe("saved");
    await loseConnection();
    expect(messagesSent()).toHaveLength(3);
    expect(new Set(messagesSent().map(({ id }) => id)).size).toBe(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    letThrough();
    await expect
      .poll(() => items().flatMap((item) => (item.side === "end" ? [item.text] : [])))
      .toEqual([message]);
    expect(userMessagesIn(await savedSession(host, sessionId()))).toHaveLength(1);
  });

  it("goes out three times at most, and then stays as an ordinary message", async () => {
    const { host, items, sessionId, window } = await sessionInWindow();
    shell.trouble = { name: "SendMessage", what: "lost", times: 9 };
    await sendIn(window, "Hello");
    for (const times of [1, 2, 3]) {
      await expect.poll(messagesSent, { timeout: 5000 }).toHaveLength(times);
      await loseConnection();
    }

    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("saved");

    expect(messagesSent()).toHaveLength(3);
    expect(new Set(messagesSent().map(({ id }) => id)).size).toBe(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    expect((await savedSession(host, sessionId()))?.items).toEqual([]);
  });

  it("is on its way also past 30 s while the connection is lost, and goes out again when it is back", async () => {
    const { items, playUntil, window } = await sessionInWindow();
    shell.trouble = { name: "SendMessage", what: "lost", times: 1 };
    await sendIn(window, await commands.recordedMessage());
    await expect.poll(messagesSent).toHaveLength(1);
    await cutOff();
    const state = () => bubbleOf(items()[0]?.id)?.dataset["state"];

    await passTheWaitUnconnected(() => expect(state()).toBe("sending"));

    await expect.poll(state).toBe("sending");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    shell.unreachable = false;
    const saved = await playUntil(turnEnded);
    expect(userMessagesIn(saved).map(({ id }) => id)).toEqual([messagesSent()[0]?.id]);
    expect(messagesSent()).toHaveLength(2);
    await expect.poll(() => items().filter((item) => item.side === "end")).toHaveLength(1);
  });

  it("does not go out again when the Session Record shows it as the connection is lost, before that is back", async () => {
    const { host, items, playUntil, sessionId, window } = await sessionInWindow();
    shell.held = "Both";
    shell.unreachable = true;
    await sendIn(window, await commands.recordedMessage());
    await expect
      .poll(async () => userMessagesIn(await savedSession(host, sessionId())).map(({ id }) => id))
      .toEqual([messagesSent()[0]?.id ?? "none sent"]);
    await expect
      .poll(() => new Set(shell.heldMessages.map(({ tag }) => tag)))
      .toEqual(new Set(["Chunk", "Exit"]));
    shell.closeHeard = "byHand";
    shell.socket?.close();
    await expect.poll(() => shell.heldClose).toBeDefined();
    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("sending");

    letStreamsThrough();
    hearClose();
    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("saved");
    expect(messagesSent()).toHaveLength(1);
    shell.unreachable = false;
    await loseConnection();

    expect(userMessagesIn(await playUntil(turnEnded))).toHaveLength(1);
    expect(messagesSent()).toHaveLength(1);
  });

  it("does not go out again when the Session Record showed it before the connection was lost", async () => {
    const { items, playUntil, window } = await sessionInWindow();
    shell.held = "Exit";
    await sendIn(window, await commands.recordedMessage());
    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("saved");

    await loseConnection();
    letThrough();

    const saved = await playUntil(turnEnded);
    expect(userMessagesIn(saved)).toHaveLength(1);
    expect(messagesSent()).toHaveLength(1);
  });

  it("goes back to the message box after what was typed and attached since when the Host refuses it, with its images, and is there after a reload", async () => {
    const opened = await sessionInWindow({ recording: imageDescribed });
    const { items, reload, sessionId, view, window } = opened;
    const circle = await theCircle();
    pickFiles(view(), [{ ...circle, name: "sent.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    shell.held = "Exit";
    const refusal = await sendUnderAUsedId(opened, "What is this?");
    await expect.poll(() => items().filter((item) => item.side === "end")).toHaveLength(1);
    await expect.poll(() => shell.heldMessages.length).toBeGreaterThan(0);
    await messageBoxIn(window).fill("Typed since");
    pickFiles(view(), [{ ...circle, name: "since.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    letThrough();

    await expectHandedBack(window, view, items, refusal);
    await reload();
    await expect.element(messageBoxIn(window)).toHaveValue("Typed since\n\nWhat is this?");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect
      .poll(async () => (await draftKeptOf(sessionId()))?.images.map(([name]) => name))
      .toEqual(["since.png", "sent.png"]);
  });

  it("goes back to the message box when the Host refuses it as it goes out again after more than 30 s, and is never an ordinary message meanwhile", async () => {
    const opened = await sessionInWindow({ recording: imageDescribed });
    const { host, items, reload, sessionId, view, window } = opened;
    const circle = await theCircle();
    pickFiles(view(), [{ ...circle, name: "sent.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    shell.trouble = { name: "SendMessage", what: "lost", times: 1 };
    const refusal = await sendUnderAUsedId(opened, "What is this?");
    pickFiles(view(), [{ ...circle, name: "since.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await cutOff();
    const states: Array<string | null | undefined> = [];
    const [bubble] = items().map(({ id }) => bubbleOf(id));
    const state = () => bubble?.dataset["state"];
    new MutationObserver((changes) =>
      states.push(...changes.map(({ oldValue }) => oldValue), state()),
    ).observe(bubble ?? expect.fail("The message is not shown."), {
      attributeFilter: ["data-state"],
      attributeOldValue: true,
    });
    await passTheWaitUnconnected(() => expect(state()).toBe("sending"));
    await expect.poll(state).toBe("sending");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await messageBoxIn(window).fill("Typed since");
    expect(messagesSent()).toHaveLength(1);

    shell.unreachable = false;

    await expectHandedBack(window, view, items, refusal);
    expect(states).not.toContain("saved");
    expect(messagesSent()).toHaveLength(2);
    expect((await savedSession(host, sessionId()))?.items).toEqual([]);
    await reload();
    await expect.element(messageBoxIn(window)).toHaveValue("Typed since\n\nWhat is this?");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect
      .poll(async () => (await draftKeptOf(sessionId()))?.images.map(([name]) => name))
      .toEqual(["since.png", "sent.png"]);
  });

  it("goes out again when the connection is lost after a reply that cannot be read, and is back in the message box when the Host refuses it then", async () => {
    const opened = await sessionInWindow({ recording: imageDescribed });
    const { host, items, sessionId, view, window } = opened;
    const circle = await theCircle();
    pickFiles(view(), [{ ...circle, name: "sent.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    shell.trouble = { name: "SendMessage", what: "unreadable", times: 1 };
    const refusal = await sendUnderAUsedId(opened, "What is this?");
    pickFiles(view(), [{ ...circle, name: "since.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).fill("Typed since");
    await expect.poll(() => bubbleOf(items()[0]?.id)?.dataset["state"]).toBe("sending");
    await cutOff();
    expect(messagesSent()).toHaveLength(1);

    shell.unreachable = false;

    await expectHandedBack(window, view, items, refusal);
    const [first, again, ...more] = messagesSent();
    expect(again).toEqual(first);
    expect(more).toEqual([]);
    expect((await savedSession(host, sessionId()))?.items).toEqual([]);
  });
});

const queuedByTheHost = async ({
  host,
  sessionId,
}: Pick<Awaited<ReturnType<typeof sessionAtWork>>, "host" | "sessionId">) =>
  (await savedSession(host, sessionId()))?.queue.messages.map(({ id }) => String(id));

describe("a message on its way to the queue", () => {
  const saving = { state: "saving", line: "Next." };
  const waiting = { state: "waiting", line: "Next." };

  const expectOneOrdinaryRow = async (
    { all, sessionId, window }: Awaited<ReturnType<typeof sessionAtWork>>,
    behindIt: ReadonlyArray<ReturnType<typeof queuedRowsIn>[number]> = [],
  ) => {
    await expect.poll(() => queuedRowsIn(all)).toEqual([waiting, ...behindIt]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    expect(regionIn(window).getByText("Next.", { exact: true }).query()).toBeNull();
  };

  const expectOneRowAsTheHostsWordComes = async (
    opened: Awaited<ReturnType<typeof sessionAtWork>>,
    before: typeof saving | typeof waiting,
  ) => {
    const { all, host, sessionId } = opened;
    const rows: Array<ReturnType<typeof queuedRowsIn>> = [];
    new MutationObserver(() => rows.push(queuedRowsIn(all))).observe(
      all("body")[0] ?? expect.fail("The page has no body."),
      { childList: true, subtree: true, attributes: true },
    );
    letThrough();
    // The Host's word of this one comes behind that of the message sent before, on one stream.
    await queueByHost(host, sessionId(), ["Behind it."]);
    await expectOneOrdinaryRow(opened, [{ state: "waiting", line: "Behind it." }]);
    const ofIt = rows.map((shown) => shown.filter(({ line }) => line === "Next."));
    const told = ofIt.findIndex(([row]) => row?.state === "waiting");
    expect(ofIt).toEqual(rows.map((_, place) => [place < told ? before : waiting]));
  };

  it("is an ordinary row once 30 s passed without word from the Host that has it, and is one row once that word comes", async () => {
    const opened = await sessionAtWork();
    const { all, window } = opened;
    shell.held = "Both";
    await messageBoxIn(window).fill("Next.");
    await userEvent.keyboard(commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([saving]);
    await expect
      .poll(() => queuedByTheHost(opened))
      .toEqual([messagesSent()[1]?.id ?? "none sent"]);

    await passTheWait(() => expect(queuedRowsIn(all)).toEqual([saving]));

    await expectOneOrdinaryRow(opened);
    await expectOneRowAsTheHostsWordComes(opened, waiting);
    expect(messagesSent()).toHaveLength(2);
  });

  it.each([
    { cut: "before the Host has it", what: "lost", heldBefore: 0 },
    { cut: "after the Host has it", what: "closesAfter", heldBefore: 1 },
  ] as const)(
    "is still being saved 30 s after the connection was lost $cut, goes out again as it went out, and is queued once",
    async ({ heldBefore, what }) => {
      const opened = await sessionAtWork();
      const { all, window } = opened;
      shell.held = "Both";
      shell.trouble = { name: "SendMessage", what, times: 1 };
      await messageBoxIn(window).fill("Next.");
      await cutOff(async () => {
        await userEvent.keyboard(commandEnter);
        await expect.poll(messagesSent).toHaveLength(2);
        if (what === "lost") {
          shell.socket?.close();
        }
      });
      await expect.poll(async () => (await queuedByTheHost(opened))?.length).toBe(heldBefore);

      await passTheWaitUnconnected();

      expect(queuedRowsIn(all)).toEqual([saving]);
      await expect.element(messageBoxIn(window)).toHaveValue("");
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
      expect(messagesSent()).toHaveLength(2);
      shell.unreachable = false;
      await expect.poll(messagesSent, { timeout: 10_000 }).toHaveLength(3);
      const [, first, again] = messagesSent();
      expect(again).toEqual(first);
      expect(choicesToQueueSent()).toEqual([false, true, true]);
      await expect.poll(() => queuedByTheHost(opened)).toEqual([first?.id]);
      await expectOneRowAsTheHostsWordComes(opened, saving);
      expect((await queuedByTheHost(opened))?.[0]).toBe(first?.id);
      expect(messagesSent()).toHaveLength(3);
    },
  );

  it("goes back to the message box with its image, and leaves the queue, when it could not be put on the connection for 30 s", async () => {
    const opened = await sessionAtWork();
    const { all, view, window } = opened;
    pickFiles(view(), [await theCircle()]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).fill("Next.");
    closeBeforeTheMessage();
    await userEvent.keyboard(commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([saving]);
    await expect.element(messageBoxIn(window)).toHaveValue("");

    await passTheWait(() => {
      expect(queuedRowsIn(all)).toEqual([saving]);
      expect(thumbnailsIn(view())).toEqual([]);
    });

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await expect.element(messageBoxIn(window)).toHaveValue("Next.");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => queuedRowsIn(all)).toEqual([]);
    expect(await queuedByTheHost(opened)).toEqual([]);
  });

  it("goes back to the message box with its image, and leaves the queue, when the Host refuses it as it goes out again after more than 30 s", async () => {
    const opened = await sessionAtWork();
    const { all, view, window } = opened;
    pickFiles(view(), [await theCircle()]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    shell.trouble = { name: "SendMessage", what: "lost", times: 1 };
    const refusal = await sendUnderAUsedId(opened, "Next.", commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([saving]);
    await cutOff();
    await passTheWaitUnconnected();
    expect(queuedRowsIn(all)).toEqual([saving]);
    expect(messagesSent()).toHaveLength(2);

    shell.unreachable = false;

    await expect.element(window.getByRole("alert"), { timeout: 10_000 }).toHaveTextContent(refusal);
    await expect.element(messageBoxIn(window)).toHaveValue("Next.");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => queuedRowsIn(all)).toEqual([]);
    expect(choicesToQueueSent()).toEqual([false, true, true]);
    expect(await queuedByTheHost(opened)).toEqual([]);
  });
});

/** Has the request of that name lost on its way, so that no answer to it comes. */
const loseOnItsWay = (name: string) => {
  shell.held = "Exit";
  shell.trouble = { name, what: "lost", times: 1 };
};

const expectNotAskedAgain = async (name: string) => {
  await expect.poll(() => timesAsked(name)).toBe(1);
  await loseConnection();
  await loseConnection();
  expect(timesAsked(name)).toBe(1);
};

/** Has the Host carry the request of that name out, with its answer lost and no other connection to be had. */
const loseItsAnswer = (name: string) => {
  shell.unreachable = true;
  shell.trouble = { name, what: "closesAfter", times: 1 };
};

const expectAlertUntilConnected = async (
  window: FrameLocator,
  said:
    | "session.notStopped.unreachable"
    | "session.notAnswered.unreachable"
    | "session.notChanged.unreachable",
  isDone: () => Promise<boolean>,
) => {
  await expect.element(window.getByRole("alert")).toHaveTextContent(text(said));
  await expect.poll(isDone).toBe(true);
  await expect.element(window.getByRole("alert")).toBeVisible();
  shell.unreachable = false;
  await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
};

describe("a request other than a message whose connection is lost before its answer", () => {
  it("a rename is not asked again", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    loseOnItsWay("RenameSession");
    await renameInMenu(window, "Tea notes");
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Coffee notes{Enter}");

    await expectNotAskedAgain("RenameSession");

    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");
  });

  it("a delete is not asked again", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    loseOnItsWay("DeleteSession");
    await confirmDelete(await deleteInMenu(window, "Tea notes"));

    await expectNotAskedAgain("DeleteSession");

    expect(await hostHolds(host, sessionId())).toBe(true);
  });

  it("a Stop of the Turn is not asked again", async () => {
    const { host, sessionId, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    await expect.element(stopButtonIn(window)).toBeVisible();
    loseOnItsWay("StopTurn");
    await stopButtonIn(window).click();

    await expectNotAskedAgain("StopTurn");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notStopped.unreachable"));
    expect((await savedSession(host, sessionId()))?.turns[0]?.end).toBeNull();
  });

  it("a Stop of a Background Task is not asked again", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });
    await throughBothTurns(window, playUntil);
    await tasksDockLineIn(window).click();
    loseOnItsWay("StopBackgroundTask");
    await window
      .getByRole("button", {
        name: text("session.backgroundTasks.stopTask", { task: "Sleep 301 seconds in background" }),
      })
      .click();

    await expectNotAskedAgain("StopBackgroundTask");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.backgroundTasks.notStopped.unreachable"));
    expect(tasksListedIn(all)).toHaveLength(2);
  });

  it("an answer is not asked again", async () => {
    const { playUntil, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();
    loseOnItsWay("AnswerRequest");
    await buttonIn(window, "session.request.allow").click();

    await expectNotAskedAgain("AnswerRequest");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notAnswered.unreachable"));
    await expect.element(requestCardIn(window)).toBeVisible();
  });

  it("a Stop the Host carried out is said not to be until the page is connected again", async () => {
    const { host, sessionId, window } = await sessionAtWork();
    loseItsAnswer("StopTurn");

    await stopButtonIn(window).click();

    await expectAlertUntilConnected(window, "session.notStopped.unreachable", async () => {
      const saved = await savedSession(host, sessionId());
      return saved?.turns[0]?.end?.reason === "interrupted";
    });
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    expect(timesAsked("StopTurn")).toBe(1);
  });

  it("an answer the Host took is said not to be given until the page is connected again", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: permissionAllowed,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();
    loseItsAnswer("AnswerRequest");

    await buttonIn(window, "session.request.allow").click();

    await expectAlertUntilConnected(window, "session.notAnswered.unreachable", async () => {
      const saved = await savedSession(host, sessionId());
      return saved !== undefined && requestsIn(saved)[0]?.closing === "completed";
    });
    await expect.poll(() => requestCardIn(window).query()).toBeNull();
    expect(timesAsked("AnswerRequest")).toBe(1);
  });

  it("a change of the Session's settings is not asked again", async () => {
    const { window } = await sessionInWindow();
    const before = timesAsked("ChangeSessionSettings");
    loseOnItsWay("ChangeSessionSettings");
    await pickIn(window, permissionModeIn(window), text("session.permissionMode.acceptEdits"));
    await expect.poll(() => timesAsked("ChangeSessionSettings")).toBe(before + 1);

    await loseConnection();
    await loseConnection();

    expect(timesAsked("ChangeSessionSettings")).toBe(before + 1);
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notChanged.unreachable"));
  });
});

const queuedRowIn = (window: FrameLocator, message: string) =>
  queueIn(window).getByRole("listitem").filter({ hasText: message });

type RowControl = "sendNow" | "edit" | "remove" | "moveUp" | "moveDown" | "cancelEdit";

const rowControlIn = (window: FrameLocator, message: string, control: RowControl) =>
  queuedRowIn(window, message).getByRole("button", {
    name: text(`session.queue.${control}`),
    exact: true,
  });

const waysToUse = [
  {
    way: "by pointer",
    use: async (window: FrameLocator, message: string, control: RowControl) => {
      await userEvent.hover(queuedRowIn(window, message));
      await rowControlIn(window, message, control).click();
    },
  },
  {
    way: "by keyboard",
    use: async (window: FrameLocator, message: string, control: RowControl) => {
      const element = rowControlIn(window, message, control);
      await expect.element(element).toBeEnabled();
      element.element().focus();
      await userEvent.keyboard("{Enter}");
    },
  },
] as const;

const [byPointer] = waysToUse;

const linesIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  queuedRowsIn(all).map(({ line }) => line);

const queueHeadIn = (window: FrameLocator, reads: "queued" | "paused") =>
  queueIn(window).getByRole("button", { name: text(`session.queue.${reads}`), exact: true });

const noticeIn = (
  window: FrameLocator,
  notice:
    | "alreadySent"
    | "notQueued"
    | "someAlreadySent"
    | "clearedEditKept"
    | "someAlreadySentEditKept"
    | "waitsInFront"
    | "waitsInPausedFront"
    | "editedOneSent"
    | "editKept"
    | "editDropped",
) => window.getByText(text(`session.queue.notice.${notice}`), { exact: true });

/**
 * A Session with a held queue and no Turn, once a Turn was stopped. The Harness answers `next` in a
 * Turn after it.
 */
const sessionWithHeldQueue = async (queued: (next: string) => ReadonlyArray<string>) => {
  const { second: next, ...opened } = await sessionAtWork(stoppedTurn);
  await opened.playUntil(answerArriving);
  await queueByHost(opened.host, opened.sessionId(), queued(next));
  await stopButtonIn(opened.window).click();
  await opened.playUntil(turnEnded);
  await expect.element(queueHeadIn(opened.window, "paused")).toBeVisible();
  await expect.element(stopButtonIn(opened.window)).not.toBeInTheDocument();
  return { ...opened, next };
};

const requestsNamed = (name: string) => shell.requestIds.filter((sent) => sent.name === name);

type SessionAtTheHost = Pick<Awaited<ReturnType<typeof sessionAtWork>>, "host" | "sessionId">;

const queuedAtHost = async ({ host, sessionId }: SessionAtTheHost, message: string) => {
  const saved = await savedSession(host, sessionId());
  const queued = saved?.queue.messages.find((one) => one.text === message);
  return {
    sessionId: sessionId(),
    messageId: queued?.id ?? expect.fail(`Nothing is queued as ${message}`),
  };
};

/** Has another Client send the Queued Message now, as one that was taken meanwhile. */
const takenMeanwhile = async (session: SessionAtTheHost, message: string) => {
  const queued = await queuedAtHost(session, message);
  await askHost(session.host, (client) => client.SendQueuedNow(queued));
};

const removedMeanwhile = async (session: SessionAtTheHost, message: string) => {
  const queued = await queuedAtHost(session, message);
  await askHost(session.host, (client) => client.RemoveQueuedMessage(queued));
};

describe("the controls on a row of the queue", () => {
  it("are Send now at all times, and Edit, Remove, Move up and Move down while the row is hovered or has the focus", async () => {
    const { host, sessionId, window } = await sessionAtWork();
    await queueByHost(host, sessionId(), ["One.", "Two."]);
    const opacity = (control: RowControl) => {
      const tools = rowControlIn(window, "One.", control).element().closest("li > div > span");
      return getComputedStyle(tools ?? rowControlIn(window, "One.", control).element()).opacity;
    };
    const hidden = ["edit", "remove", "moveUp", "moveDown"] as const;
    await expect.element(rowControlIn(window, "One.", "sendNow")).toBeVisible();
    await expect.poll(() => hidden.map(opacity)).toEqual(["0", "0", "0", "0"]);
    expect(opacity("sendNow")).toBe("1");

    await userEvent.hover(queuedRowIn(window, "One."));
    await expect.poll(() => hidden.map(opacity)).toEqual(["1", "1", "1", "1"]);
    await userEvent.hover(messageBoxIn(window));
    await expect.poll(() => hidden.map(opacity)).toEqual(["0", "0", "0", "0"]);

    rowControlIn(window, "One.", "sendNow").element().focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.poll(() => hidden.map(opacity)).toEqual(["1", "1", "1", "1"]);
    await expect.element(rowControlIn(window, "One.", "moveDown")).toHaveFocus();
  });

  it.each(waysToUse)(
    "move a message up and down and remove one $way, and the first cannot go up nor the last down",
    async ({ use, way }) => {
      const { all, host, sessionId, window } = await sessionAtWork();
      for (const message of ["One.", "Two.", "Three."]) {
        await messageBoxIn(window).fill(message);
        await userEvent.keyboard(commandEnter);
      }
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Two.", "Three."]);
      const atHost = async () =>
        (await savedSession(host, sessionId()))?.queue.messages.map((message) => message.text);

      await use(window, "Three.", "moveUp");
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Three.", "Two."]);
      if (way === "by keyboard") {
        await expect.element(rowControlIn(window, "Three.", "moveUp")).toHaveFocus();
        await userEvent.keyboard("{Enter}");
      } else {
        await use(window, "Three.", "moveUp");
      }
      await expect.poll(() => linesIn(all)).toEqual(["Three.", "One.", "Two."]);
      await expect.element(rowControlIn(window, "Three.", "moveUp")).toBeDisabled();
      await expect.element(rowControlIn(window, "Two.", "moveDown")).toBeDisabled();
      await use(window, "One.", "moveDown");
      await expect.poll(() => linesIn(all)).toEqual(["Three.", "Two.", "One."]);
      await use(window, "Two.", "remove");

      await expect.poll(() => linesIn(all)).toEqual(["Three.", "One."]);
      await expect.poll(atHost).toEqual(["Three.", "One."]);
      expect(queuedRowsIn(all).map(({ state }) => state)).toEqual(["waiting", "waiting"]);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each(waysToUse)(
    "Send now while no Turn runs, $way, starts the message's Turn ahead of the others and has the paused queue go on",
    async ({ use }) => {
      const { all, host, next, playUntil, sessionId, window } = await sessionWithHeldQueue(
        (answered) => ["Behind it.", answered],
      );

      await use(window, next, "sendNow");

      const saved = await playUntil((now) => now.turns.length === 2);
      expect(userMessagesIn(saved)).toHaveLength(2);
      await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
      await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
      await expect.element(queueHeadIn(window, "queued")).toBeVisible();
      expect((await savedSession(host, sessionId()))?.queue.held).toBe(false);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it.each(waysToUse)(
    "Send now while a Turn runs, $way, hands the message into the Turn, which goes on",
    async ({ use }) => {
      const { all, host, playUntil, sessionId, window } = await sessionInWindow({
        recording: messageIntoTurn,
      });
      const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
      await sendIn(window, first);
      await playUntil(toolRunning);
      await queueByHost(host, sessionId(), ["Behind it.", second]);

      await use(window, second, "sendNow");

      await expect.element(regionIn(window).getByText(second, { exact: true })).toBeVisible();
      await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
      const saved = await savedSession(host, sessionId());
      const [sentFirst, handedIn] = userMessagesIn(saved);
      expect(handedIn?.turnId).toBe(sentFirst?.turnId);
      expect(saved?.turns.map(({ end }) => end)).toEqual([null]);
      await expect.element(stopButtonIn(window)).toBeVisible();
      const finished = await playUntil(turnEnded);
      expect(finished.turns[0]?.end?.reason).toBe("completed");
    },
  );

  it("Send now on a Slash Command while a Turn runs moves it to the front, stops nothing and says so", async () => {
    const { all, host, sessionId, window } = await sessionAtWork();
    await queueByHost(host, sessionId(), ["One.", "/compact"]);
    await expect
      .element(rowControlIn(window, "/compact", "sendNow"))
      .toHaveAttribute("title", text("session.queue.sendNow.goesToTheFront"));

    await byPointer.use(window, "/compact", "sendNow");

    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);
    await expect.element(noticeIn(window, "waitsInFront")).toBeVisible();
    await expect.element(stopButtonIn(window)).toBeVisible();
    expect((await savedSession(host, sessionId()))?.turns.map(({ end }) => end)).toEqual([null]);
  });

  it("Send now on a Slash Command while the queue is paused says that the queue is paused", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await queueByHost(host, sessionId(), ["One.", "/compact"]);
    await stopButtonIn(window).click();
    await expect.element(queueHeadIn(window, "paused")).toBeVisible();
    await expect
      .element(rowControlIn(window, "/compact", "sendNow"))
      .toHaveAttribute("title", text("session.queue.sendNow.goesToThePausedFront"));

    await byPointer.use(window, "/compact", "sendNow");

    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);
    await expect.element(noticeIn(window, "waitsInPausedFront")).toBeVisible();
    await expect.element(noticeIn(window, "waitsInFront")).not.toBeInTheDocument();
    const stopped = await playUntil(turnEnded);
    expect(stopped.turns).toHaveLength(1);
    expect(stopped.queue.held).toBe(true);
    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);
  });

  it("Send now on a Slash Command says that the queue is paused once the page has heard that it is", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await queueByHost(host, sessionId(), ["One.", "/compact"]);
    await expect.poll(() => linesIn(all)).toEqual(["One.", "/compact"]);
    shell.held = "Chunk";
    await askHost(host, (client) => client.StopTurn({ sessionId: sessionId() }));

    await byPointer.use(window, "/compact", "sendNow");

    await expect.element(noticeIn(window, "waitsInFront")).toBeVisible();
    letThrough();
    await expect.element(noticeIn(window, "waitsInPausedFront")).toBeVisible();
    await expect.element(noticeIn(window, "waitsInFront")).not.toBeInTheDocument();
    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);
  });

  it.each([
    { order: "once a second Client answers the request", refusedFirst: true },
    { order: "at once where the answer was heard of before the refusal", refusedFirst: false },
  ])("the notice that a request waits goes $order", async ({ refusedFirst }) => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: permissionAllowed,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    const asking = await playUntil(requestWaiting);
    const request = asking.items.find(
      ({ closing, content }) => content._tag === "HarnessRequest" && closing === null,
    );
    const itemId = request?.id ?? expect.fail("No request waits.");
    await queueByHost(host, sessionId(), ["Next."]);
    shell.held = refusedFirst ? undefined : "Exit";
    await byPointer.use(window, "Next.", "sendNow");
    if (refusedFirst) {
      await expect
        .element(window.getByRole("alert"))
        .toHaveTextContent(text("session.refused.requestOpen"));
    } else {
      await expect
        .poll(() => shell.heldMessages.some(({ name }) => name === "SendQueuedNow"))
        .toBe(true);
    }

    await askHost(host, (client) =>
      client.AnswerRequest({ sessionId: sessionId(), itemId, answer: new Allow({}) }),
    );
    await playUntil(({ items }) =>
      items.some(({ closing, id }) => id === itemId && closing !== null),
    );
    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
    letThrough();

    await expect.element(rowControlIn(window, "Next.", "sendNow")).toBeEnabled();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("Send now while a request waits is refused above its card with the reason, the message stays queued, and the notice goes with the answer", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: permissionAllowed,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await queueByHost(host, sessionId(), ["Next."]);

    await byPointer.use(window, "Next.", "sendNow");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.requestOpen"));
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Next." }]);
    await userEvent.hover(queuedRowIn(window, "Next."));
    await expect.element(rowControlIn(window, "Next.", "edit")).toBeDisabled();
    await expect
      .element(rowControlIn(window, "Next.", "edit"))
      .toHaveAttribute("title", text("session.queue.edit.answerFirst"));
    await buttonIn(window, "session.request.allow").click();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("Send now into a Turn in another Permission Mode says why as a sent message does, and the message stays queued", async () => {
    const { all, host, sessionId, window } = await turnInAnotherModeThanTheBox();
    await queueByHost(host, sessionId(), ["Next."]);

    await byPointer.use(window, "Next.", "sendNow");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));
    await expect.poll(() => linesIn(all)).toEqual(["Next."]);
    await expect.element(messageBoxIn(window)).toHaveValue("one more");
  });

  it("Send now is off while the Turn is being stopped, as the Turn takes no message then", async () => {
    const { host, playUntil, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await queueByHost(host, sessionId(), ["Next."]);
    await expect.element(rowControlIn(window, "Next.", "sendNow")).toBeEnabled();

    await stopButtonIn(window).click();

    await expect.element(rowControlIn(window, "Next.", "sendNow")).toBeDisabled();
    await playUntil(turnEnded);
    await expect.element(rowControlIn(window, "Next.", "sendNow")).toBeEnabled();
  });
});

const sendFirstKeys = "{Meta>}{Shift>}{Enter}{/Shift}{/Meta}";

describe("⌘⇧Enter", () => {
  it("sends the first Queued Message now from the message box, whose text and open menu of Slash Commands stay, and from anywhere else in the page", async () => {
    const { all, next, playUntil, sessionId, window } = await sessionWithHeldQueue((answered) => [
      answered,
      "Behind it.",
      "Last.",
    ]);
    await expect
      .element(rowControlIn(window, next, "sendNow"))
      .toHaveAttribute(
        "title",
        text("session.queue.sendNow.byKey", { does: text("session.queue.sendNow.startsATurn") }),
      );
    await messageBoxIn(window).fill("Mine");

    await userEvent.keyboard(sendFirstKeys);

    await playUntil((saved) => saved.turns.length === 2);
    await expect.poll(() => linesIn(all)).toEqual(["Behind it.", "Last."]);
    await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Mine");
    expect(messagesSent()).toHaveLength(1);

    queueHeadIn(window, "queued").element().focus();
    await userEvent.keyboard(sendFirstKeys);

    await expect.poll(() => linesIn(all)).toEqual(["Last."]);
    expect(requestsNamed("SendQueuedNow")).toHaveLength(2);
    await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(1);
  });

  it("sends the first Queued Message now with the menu of Slash Commands open, which stays open, and puts no command into the message box", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionWithSlashCommands();
    await sendIn(window, await commands.recordedMessage(slashCommands));
    await playUntil((saved) => saved.turns.length === 1);
    await queueByHost(host, sessionId(), ["One.", "/compact"]);
    await userEvent.hover(messageBoxIn(window));
    await expect.poll(() => linesIn(all)).toEqual(["One.", "/compact"]);
    await messageBoxIn(window).fill("/con");
    await expect.element(slashMenuIn(window)).toBeVisible();

    await userEvent.keyboard(sendFirstKeys);

    await expect.element(regionIn(window).getByText("One.", { exact: true })).toBeVisible();
    await expect.poll(() => linesIn(all)).toEqual(["/compact"]);
    await expect.element(messageBoxIn(window)).toHaveValue("/con");
    await expect.element(slashMenuIn(window)).toBeVisible();
    expect(requestsNamed("SendQueuedNow")).toHaveLength(1);
    expect(messagesSent()).toHaveLength(1);
  });

  it("puts no command from the open menu of Slash Commands into the message box, and sends nothing where nothing is queued", async () => {
    const { all, window } = await sessionWithSlashCommands();
    await messageBoxIn(window).fill("/con");
    await expect.element(slashMenuIn(window)).toBeVisible();

    await userEvent.keyboard(sendFirstKeys);

    await expect.element(messageBoxIn(window)).not.toHaveValue("/context ");
    expect(requestsNamed("SendQueuedNow")).toEqual([]);
    expect(messagesSent()).toEqual([]);
    expect(linesIn(all)).toEqual([]);
  });
});

/** Edits a message queued while a Turn runs, which that Turn answers once it is sent into it. */
const editingWhileATurnRuns = async (written: string, own: string) => {
  const opened = await sessionInWindow({ recording: messageIntoTurn });
  const { host, playUntil, sessionId, window } = opened;
  const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
  await sendIn(window, first);
  await playUntil(toolRunning);
  await queueByHost(host, sessionId(), [second]);
  if (own !== "") {
    await messageBoxIn(window).fill(own);
  }
  await byPointer.use(window, second, "edit");
  await expect.element(messageBoxIn(window)).toHaveValue(second);
  if (written !== second && written !== "") {
    await messageBoxIn(window).fill(written);
  }
  return { ...opened, second };
};

describe("the edit of a Queued Message", () => {
  it.each(waysToUse)(
    "$way takes its text and images into the message box and leaves the Session's own unsent text and image as they were, both also after a reload, until it is saved",
    async ({ use }) => {
      const opened = await sessionAtWork(imageIntoTurn);
      const { all, host, reload, sessionId, view, window } = opened;
      const circle = await theCircle();
      pickFiles(view(), [{ ...circle, name: "queued.png" }]);
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
      await messageBoxIn(window).fill("As sent.");
      await userEvent.keyboard(commandEnter);
      await expect.poll(() => linesIn(all)).toEqual(["As sent."]);
      await queueByHost(host, sessionId(), ["Behind it."]);
      const before = await savedSession(host, sessionId());
      await messageBoxIn(window).fill("My own");
      pickFiles(view(), [
        { ...circle, name: "own.png" },
        { ...circle, name: "own too.png" },
      ]);
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);

      await use(window, "As sent.", "edit");

      await expect.element(messageBoxIn(window)).toHaveValue("As sent.");
      await expect.element(messageBoxIn(window)).toHaveFocus();
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
      await expect
        .element(queuedRowIn(window, "As sent.").getByText(text("session.queue.editing")))
        .toBeVisible();
      await expect
        .poll(() => queuedRowsIn(all).map(({ state }) => state))
        .toEqual(["editing", "waiting"]);
      await expect.element(rowControlIn(window, "As sent.", "sendNow")).not.toBeInTheDocument();
      await userEvent.hover(queuedRowIn(window, "Behind it."));
      await expect.element(rowControlIn(window, "Behind it.", "edit")).toBeDisabled();
      await messageBoxIn(window).fill("Edited.");
      await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(2);
      await expect
        .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
        .toEqual(expect.arrayContaining(["Edited.", "My own"]));

      await reload();

      await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
      await expect.poll(() => linesIn(all)).toEqual(["As sent.", "Behind it."]);
      await window.getByRole("button", { name: text("session.messageBox.saveEdit") }).click();

      await expect.poll(() => linesIn(all)).toEqual(["Edited.", "Behind it."]);
      await expect.element(messageBoxIn(window)).toHaveValue("My own");
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
      const after = await savedSession(host, sessionId());
      expect(after?.queue.messages[0]).toMatchObject({
        id: before?.queue.messages[0]?.id,
        text: "Edited.",
        images: before?.queue.messages[0]?.images,
      });
      expect(after?.queue.messages[0]?.images).toHaveLength(1);
      await reload();
      await expect.element(messageBoxIn(window)).toHaveValue("My own");
      await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    },
  );

  it("is saved by Enter, and cannot be saved with nothing in it", async () => {
    const { all, host, sessionId, window } = await sessionAtWork();
    await queueByHost(host, sessionId(), ["As sent."]);
    await byPointer.use(window, "As sent.", "edit");
    const save = window.getByRole("button", { name: text("session.messageBox.saveEdit") });

    await messageBoxIn(window).fill("");
    await expect.element(save).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    expect(requestsNamed("EditQueuedMessage")).toEqual([]);
    await messageBoxIn(window).fill("Edited.");
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => linesIn(all)).toEqual(["Edited."]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    expect(messagesSent()).toHaveLength(1);
  });

  it.each(waysToUse)(
    "$way is cancelled on its row, which leaves the message as it was and brings the Session's own unsent text back",
    async ({ use }) => {
      const { all, host, reload, sessionId, window } = await sessionAtWork();
      await queueByHost(host, sessionId(), ["As sent."]);
      await messageBoxIn(window).fill("My own");
      await use(window, "As sent.", "edit");
      await messageBoxIn(window).fill("Edited.");

      await use(window, "As sent.", "cancelEdit");

      await expect.element(messageBoxIn(window)).toHaveValue("My own");
      await expect.element(messageBoxIn(window)).toHaveFocus();
      await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "As sent." }]);
      expect(requestsNamed("EditQueuedMessage")).toEqual([]);
      await expect
        .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
        .toEqual(["My own"]);
      await reload();
      await expect.element(messageBoxIn(window)).toHaveValue("My own");
    },
  );

  it.each([
    { keeps: "stays in the empty message box", own: "", box: "Edited.", notice: "editKept" },
    { keeps: "is dropped for own text", own: "My own", box: "My own", notice: "editDropped" },
  ] as const)(
    "whose message is taken meanwhile $keeps, a notice says so, and a reload shows the same",
    async ({ box, notice, own }) => {
      const opened = await editingWhileATurnRuns("Edited.", own);
      const { all, reload, second, sessionId, window } = opened;

      await takenMeanwhile(opened, second);

      await expect.element(noticeIn(window, notice)).toBeVisible();
      await expect.element(messageBoxIn(window)).toHaveValue(box);
      await expect.element(regionIn(window).getByText(second, { exact: true })).toBeVisible();
      await expect.poll(() => linesIn(all)).toEqual([]);
      await expect.element(sendButtonIn(window)).toBeEnabled();
      await expect
        .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
        .toEqual([box]);
      await reload();
      await expect.element(messageBoxIn(window)).toHaveValue(box);
    },
  );

  it.each([
    { hears: "from the Session Record", saves: false },
    { hears: "from the answer to its save", saves: true },
  ])(
    "whose message another Client removed is kept behind the own text, and is not told as sent, where the page hears of it $hears",
    async ({ saves }) => {
      const opened = await editingWhileATurnRuns("Edited.", "My own");
      const { all, second, sessionId, window } = opened;
      shell.held = saves ? "Chunk" : undefined;

      await removedMeanwhile(opened, second);
      if (saves) {
        await expect.poll(() => linesIn(all)).toEqual([second]);
        await userEvent.keyboard("{Enter}");
      }

      const box = "My own\n\nEdited.";
      await expect.element(noticeIn(window, "clearedEditKept")).toBeVisible();
      await expect.element(messageBoxIn(window)).toHaveValue(box);
      letThrough();
      await expect.poll(() => linesIn(all)).toEqual([]);
      await expect.element(messageBoxIn(window)).toHaveValue(box);
      await expect.element(noticeIn(window, "clearedEditKept")).toBeVisible();
      await expect
        .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
        .toEqual([box]);
    },
  );

  it("whose message is taken as it was sent leaves nothing in the message box, and a notice says so", async () => {
    const opened = await editingWhileATurnRuns("", "");
    const { second, sessionId, window } = opened;

    await takenMeanwhile(opened, second);

    await expect.element(noticeIn(window, "editedOneSent")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });

  it("whose message is taken while the Window is away is closed as it comes back", async () => {
    const opened = await editingWhileATurnRuns("Edited.", "");
    const { address, host, second } = opened;
    const id = opened.sessionId();
    await expect
      .poll(async () => (await draftsKeptOf(id)).map(({ draft }) => draft.text))
      .toEqual(["Edited."]);
    const at = address();
    document.body.replaceChildren();
    await takenMeanwhile({ host, sessionId: () => id }, second);

    const { window } = openWindow(at);

    await expect.element(noticeIn(window, "editKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("that is saved once the message was taken says so, and stays in the message box", async () => {
    const opened = await editingWhileATurnRuns("Edited.", "");
    const { all, second, window } = opened;
    shell.held = "Chunk";
    await takenMeanwhile(opened, second);
    await expect.poll(() => linesIn(all)).toEqual([second]);

    await userEvent.keyboard("{Enter}");

    await expect.element(noticeIn(window, "editKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
    await expect.element(sendButtonIn(window)).toBeEnabled();
    letThrough();
    await expect.poll(() => linesIn(all)).toEqual([]);
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
  });
});

describe("the save of an edit whose answer comes late", () => {
  it("keeps an image that is attached meanwhile and still on its way, and takes it with the next save", async () => {
    const { all, host, sessionId, view, window } = await sessionAtWork(imageIntoTurn);
    await queueByHost(host, sessionId(), ["As sent."]);
    await byPointer.use(window, "As sent.", "edit");
    await messageBoxIn(window).fill("Edited.");
    shell.held = "Exit";
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => linesIn(all)).toEqual(["Edited."]);
    const letStored = holdStoring(view(), "wait");
    pickFiles(view(), [await theCircle()]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);
    await expect.element(rowControlIn(window, "Edited.", "cancelEdit")).toBeDisabled();

    letThrough();

    await expect.element(rowControlIn(window, "Edited.", "cancelEdit")).toBeEnabled();
    expect(thumbnailsIn(view())).toEqual(["Uploading"]);
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
    letStored();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await window.getByRole("button", { name: text("session.messageBox.saveEdit") }).click();
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "Edited." }]);
    expect((await savedSession(host, sessionId()))?.queue.messages[0]?.images).toHaveLength(1);
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });

  it("keeps an image attached meanwhile also where the message was already sent", async () => {
    const opened = await editingWhileATurnRuns("Edited.", "");
    const { second, sessionId, view, window } = opened;
    shell.held = "Both";
    await takenMeanwhile(opened, second);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => requestsNamed("EditQueuedMessage")).toHaveLength(1);
    const letStored = holdStoring(view(), "wait");
    pickFiles(view(), [await theCircle()]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);

    letThrough();
    await expect.element(regionIn(window).getByText(second, { exact: true })).toBeVisible();
    letStored();

    await expect.element(noticeIn(window, "editKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
  });

  it.each([
    { when: "on the page it began on", reloads: false },
    { when: "after a reload", reloads: true },
  ])(
    "puts nothing into the empty message box where the edit changed nothing and the page has not heard yet that the message was sent, $when",
    async ({ reloads }) => {
      const opened = await editingWhileATurnRuns("", "");
      const { all, reload, second, sessionId, window } = opened;
      if (reloads) {
        await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(1);
        await reload();
        await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "editing", line: second }]);
        await expect.element(messageBoxIn(window)).toHaveValue(second);
      }
      shell.held = "Chunk";
      await takenMeanwhile(opened, second);
      await expect.poll(() => linesIn(all)).toEqual([second]);

      await window.getByRole("button", { name: text("session.messageBox.saveEdit") }).click();

      await expect.element(noticeIn(window, "editedOneSent")).toBeVisible();
      await expect.element(messageBoxIn(window)).toHaveValue("");
      letThrough();
      await expect.poll(() => linesIn(all)).toEqual([]);
      await expect.element(messageBoxIn(window)).toHaveValue("");
      await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    },
  );
});

describe("the save of an edit that the Host refuses", () => {
  it("says in DM Bench's words that an image of the message is gone, and leaves the edit open", async () => {
    const { all, host, sessionId, view, window } = await sessionAtWork(imageIntoTurn);
    pickFiles(view(), [await theCircle()]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await messageBoxIn(window).fill("As sent.");
    await userEvent.keyboard(commandEnter);
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: "As sent." }]);
    await byPointer.use(window, "As sent.", "edit");
    await messageBoxIn(window).fill("Edited.");
    const image = (await savedSession(host, sessionId()))?.queue.messages[0]?.images[0]?.id ?? "";
    await commands.removeStoredImage(host.dataFolder, image);

    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => window.getByRole("alert").query()?.textContent)
      .toBe(text("session.queue.notSaved.imageNotFound"));
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "editing", line: "As sent." }]);
  });
});

describe("an action on a Queued Message that was already sent", () => {
  it.each([
    { control: "sendNow", asks: "SendQueuedNow" },
    { control: "remove", asks: "RemoveQueuedMessage" },
    { control: "moveDown", asks: "MoveQueuedMessage" },
  ] as const)("says so on $control, and changes nothing", async ({ asks, control }) => {
    const opened = await sessionInWindow({ recording: messageIntoTurn });
    const { all, host, playUntil, sessionId, window } = opened;
    const [first = "", second = ""] = await commands.recordedMessages(messageIntoTurn);
    await sendIn(window, first);
    await playUntil(toolRunning);
    await queueByHost(host, sessionId(), [second, "Behind it."]);
    await expect.poll(() => linesIn(all)).toEqual([second, "Behind it."]);
    shell.held = "Chunk";
    await takenMeanwhile(opened, second);
    const before = await savedSession(host, sessionId());

    await byPointer.use(window, second, control);

    await expect.element(noticeIn(window, "alreadySent")).toBeVisible();
    expect(requestsNamed(asks)).toHaveLength(1);
    expect(await savedSession(host, sessionId())).toEqual(before);
    letThrough();
    await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });
});

describe("an action on a Queued Message that another Client removed", () => {
  it.each(["sendNow", "remove", "moveDown"] as const)(
    "says on $0 that it had been removed, and not that it was sent",
    async (control) => {
      const opened = await sessionWithHeldQueue(() => ["One.", "Two."]);
      const { all, host, sessionId, window } = opened;
      shell.held = "Chunk";
      await removedMeanwhile(opened, "One.");
      const before = await savedSession(host, sessionId());
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);

      await byPointer.use(window, "One.", control);

      await expect.element(noticeIn(window, "notQueued")).toBeVisible();
      await expect.element(noticeIn(window, "alreadySent")).not.toBeInTheDocument();
      expect(await savedSession(host, sessionId())).toEqual(before);
      letThrough();
      await expect.poll(() => linesIn(all)).toEqual(["Two."]);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    },
  );
});

const wholeQueueIn = (window: FrameLocator, control: "clearAll" | "resume") =>
  queueIn(window).getByRole("button", { name: text(`session.queue.${control}`), exact: true });

const waitingAtHost = async (host: RunningHost, sessionId: SessionId) => {
  const queue = (await savedSession(host, sessionId))?.queue;
  return { held: queue?.held, texts: queue?.messages.map((message) => message.text) };
};

describe("the head of a held queue", () => {
  it("offers Resume and Clear all, open and folded, and that of a queue that is not held neither", async () => {
    const { host, playUntil, second, sessionId, window } = await sessionAtWork(stoppedTurn);
    await playUntil(answerArriving);
    await queueByHost(host, sessionId(), [second]);
    await expect.element(queueHeadIn(window, "queued")).toBeVisible();
    await expect.element(wholeQueueIn(window, "resume")).not.toBeInTheDocument();
    await expect.element(wholeQueueIn(window, "clearAll")).not.toBeInTheDocument();

    await stopButtonIn(window).click();
    await playUntil(turnEnded);

    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
    const head = queueHeadIn(window, "paused");
    await head.click();
    await expect
      .element(queueIn(window).getByText(text("session.queue.waiting", { count: "1" })))
      .toBeVisible();
    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
  });

  it.each(["by pointer", "by keyboard"])(
    "resumes $0: the next message goes out once, the head reads Queued, and the focus goes to the message box",
    async (way) => {
      const { all, host, next, playUntil, sessionId, window } = await sessionWithHeldQueue(
        (answered) => [answered, "Behind it."],
      );
      shell.held = "Exit";

      const resume = wholeQueueIn(window, "resume");
      if (way === "by pointer") {
        await resume.click();
      } else {
        resume.element().focus();
        await userEvent.keyboard("{Enter}");
      }

      await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
      await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
      await expect.element(queueHeadIn(window, "queued")).toBeVisible();
      await expect.element(messageBoxIn(window)).toHaveFocus();
      letThrough();
      const saved = await playUntil((now) => now.turns.length === 2);
      expect(userMessagesIn(saved)).toHaveLength(2);
      expect(requestsNamed("ResumeQueue")).toHaveLength(1);
      expect((await waitingAtHost(host, sessionId())).held).toBe(false);
    },
  );

  it("disables both while a Resume is under way, and offers them again once it is answered", async () => {
    const { host, sessionId, window } = await sessionWithHeldQueue((answered) => [answered]);
    shell.held = "Both";

    await wholeQueueIn(window, "resume").click();

    await expect.poll(() => requestsNamed("ResumeQueue")).toHaveLength(1);
    await expect.element(wholeQueueIn(window, "resume")).toBeDisabled();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeDisabled();
    await expect.poll(async () => (await waitingAtHost(host, sessionId())).held).toBe(false);
    letAnswersThrough("ResumeQueue");
    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
    letThrough();
    await expect.element(wholeQueueIn(window, "resume")).not.toBeInTheDocument();
  });

  it("clears the queue with one removal for each message, disables both and each row meanwhile, and starts no Turn", async () => {
    const { all, host, sessionId, window } = await sessionWithHeldQueue(() => [
      "One.",
      "Two.",
      "Three.",
    ]);
    const waiting = ["One.", "Two.", "Three."];
    await expect.poll(() => linesIn(all)).toEqual(waiting);
    await expect
      .poll(() => waitingAtHost(host, sessionId()))
      .toEqual({ held: true, texts: waiting });
    shell.held = "Both";

    await wholeQueueIn(window, "clearAll").click();

    await expect.poll(() => requestsNamed("RemoveQueuedMessage")).toHaveLength(waiting.length);
    await expect.element(wholeQueueIn(window, "resume")).toBeDisabled();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeDisabled();
    await expect.element(rowControlIn(window, "One.", "sendNow")).toBeDisabled();
    letThrough();
    await expect.poll(() => linesIn(all)).toEqual([]);
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveFocus();
    expect(new Set(requestsNamed("RemoveQueuedMessage").map(({ id }) => id)).size).toBe(3);
    expect(requestsNamed("ResumeQueue")).toEqual([]);
    expect((await savedSession(host, sessionId()))?.turns).toHaveLength(1);
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(noticeIn(window, "someAlreadySent")).not.toBeInTheDocument();
  });

  it("clears the rest where a message was sent meanwhile, says so, and leaves that one in the conversation", async () => {
    const opened = await sessionWithHeldQueue((answered) => ["One.", answered, "Three."]);
    const { all, host, next, sessionId, window } = opened;
    shell.held = "Chunk";
    await takenMeanwhile(opened, next);
    await askHost(host, (client) => client.StopTurn({ sessionId: sessionId() }));
    await expect.poll(async () => (await waitingAtHost(host, sessionId())).held).toBe(true);

    await wholeQueueIn(window, "clearAll").click();

    await expect.element(noticeIn(window, "someAlreadySent")).toBeVisible();
    expect(requestsNamed("RemoveQueuedMessage")).toHaveLength(3);
    letThrough();
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    await expect.poll(() => linesIn(all)).toEqual([]);
    await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    expect(await waitingAtHost(host, sessionId())).toEqual({ held: false, texts: [] });
  });

  it("offers no Clear all while a row's action is under way", async () => {
    const { window } = await sessionWithHeldQueue(() => ["One.", "Two."]);
    shell.held = "Both";

    await byPointer.use(window, "Two.", "moveUp");

    await expect.element(wholeQueueIn(window, "clearAll")).toBeDisabled();
    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
    letThrough();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
  });

  it.each([
    { edit: "that changed nothing goes with its message", box: "My own", written: "One." },
    {
      edit: "that changed it is kept behind the own text",
      box: "My own\n\nEdited.",
      written: "Edited.",
    },
  ])("clears a message that is being edited too: an edit $edit", async ({ box, written }) => {
    const { all, sessionId, window } = await sessionWithHeldQueue(() => ["One.", "Two."]);
    await messageBoxIn(window).fill("My own");
    await byPointer.use(window, "One.", "edit");
    await expect.element(messageBoxIn(window)).toHaveValue("One.");
    await messageBoxIn(window).fill(written);

    await wholeQueueIn(window, "clearAll").click();

    await expect.poll(() => linesIn(all)).toEqual([]);
    await expect.element(messageBoxIn(window)).toHaveValue(box);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await expect
      .poll(() => noticeIn(window, "clearedEditKept").elements().length)
      .toBe(written === "One." ? 0 : 1);
    await expect.element(noticeIn(window, "editedOneSent")).not.toBeInTheDocument();
    await expect
      .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
      .toEqual([box]);
  });
});

/** Edits "One.", the first of a held queue, while the message box holds "My own" of the Session's. */
const editingInAHeldQueue = async (queued: (next: string) => ReadonlyArray<string>) => {
  const opened = await sessionWithHeldQueue(queued);
  const { window } = opened;
  await messageBoxIn(window).fill("My own");
  await byPointer.use(window, "One.", "edit");
  await expect.element(messageBoxIn(window)).toHaveValue("One.");
  await messageBoxIn(window).fill("Edited.");
  return { ...opened, box: "My own\n\nEdited." };
};

/** The answers of the Host to the page's removals that are held back. */
const removalsAnswered = () =>
  shell.heldMessages.filter(({ name, tag }) => tag === "Exit" && name === "RemoveQueuedMessage");

/**
 * Clicks "Clear all" while the Host's answers are held back, and loses them all with the connection once
 * the Host has given them; no other connection is to be had.
 */
const clearAllUnanswered = async (
  { host, sessionId, window }: SessionAtTheHost & { readonly window: FrameLocator },
  messages: number,
) => {
  await cutOff(async () => {
    await wholeQueueIn(window, "clearAll").click();
    await expect.poll(removalsAnswered).toHaveLength(messages);
    expect(await waitingAtHost(host, sessionId())).toEqual({ held: false, texts: [] });
    shell.heldMessages = [];
    shell.socket?.close();
  });
  await expect
    .element(window.getByRole("alert"))
    .toHaveTextContent(text("session.queue.notAllAnswered"));
};

describe("Clear all while a changed edit is open and the message box holds other text", () => {
  it("keeps the edit behind that text where another Client removed its message, and tells of none that was sent", async () => {
    const opened = await editingInAHeldQueue(() => ["One.", "Two."]);
    const { all, box, sessionId, window } = opened;
    shell.held = "Chunk";
    await removedMeanwhile(opened, "One.");
    await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);

    await wholeQueueIn(window, "clearAll").click();

    await expect.element(noticeIn(window, "clearedEditKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue(box);
    letThrough();
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue(box);
    await expect.element(noticeIn(window, "clearedEditKept")).toBeVisible();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect
      .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
      .toEqual([box]);
  });

  it("tells both that another message had been sent and that the edit was kept", async () => {
    const opened = await editingInAHeldQueue((answered) => ["One.", answered]);
    const { all, box, host, next, sessionId, window } = opened;
    shell.held = "Chunk";
    await takenMeanwhile(opened, next);
    await askHost(host, (client) => client.StopTurn({ sessionId: sessionId() }));
    await expect
      .poll(() => waitingAtHost(host, sessionId()))
      .toEqual({ held: true, texts: ["One."] });
    await expect.poll(() => linesIn(all)).toEqual(["One.", next]);

    await wholeQueueIn(window, "clearAll").click();

    await expect.element(noticeIn(window, "someAlreadySentEditKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue(box);
    letThrough();
    await expect.element(queueIn(window)).not.toBeInTheDocument();
    await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
    await expect.element(noticeIn(window, "someAlreadySentEditKept")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue(box);
  });

  it("keeps the edit behind that text where the Host removed its message and the connection was lost before the answer", async () => {
    const opened = await editingInAHeldQueue(() => ["One.", "Two."]);
    const { all, box, host, sessionId, window } = opened;
    shell.held = "Both";
    await cutOff(async () => {
      await wholeQueueIn(window, "clearAll").click();
      await expect.poll(() => waitingAtHost(host, sessionId())).toEqual({ held: false, texts: [] });
      shell.heldMessages = [];
      shell.socket?.close();
    });
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.queue.notAllAnswered"));
    await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);
    await expect.element(messageBoxIn(window)).toHaveValue("Edited.");

    shell.held = undefined;
    shell.unreachable = false;

    await expect.element(queueIn(window), { timeout: 10_000 }).not.toBeInTheDocument();
    await expect.element(messageBoxIn(window)).toHaveValue(box);
    await expect.element(noticeIn(window, "clearedEditKept")).toBeVisible();
    await expect
      .poll(async () => (await draftsKeptOf(sessionId())).map(({ draft }) => draft.text))
      .toEqual([box]);
    expect(requestsNamed("RemoveQueuedMessage")).toHaveLength(2);
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    { edit: "One.", edited: "changed nothing", kept: false },
    { edit: "Edited.", edited: "was changed", kept: true },
  ])(
    "tells once the page is connected again that another message had been sent where both answers were lost, asks no removal again, and says no more that nothing changed: the edit $edited",
    async ({ edit, kept }) => {
      const opened = await editingInAHeldQueue((answered) => ["One.", answered]);
      const { all, box, host, next, sessionId, window } = opened;
      await messageBoxIn(window).fill(edit);
      shell.held = "Both";
      await takenMeanwhile(opened, next);
      await askHost(host, (client) => client.StopTurn({ sessionId: sessionId() }));
      await expect
        .poll(() => waitingAtHost(host, sessionId()))
        .toEqual({ held: true, texts: ["One."] });
      await clearAllUnanswered(opened, 2);
      await expect.poll(() => linesIn(all)).toEqual(["One.", next]);

      shell.held = undefined;
      shell.unreachable = false;

      const notice = kept ? "someAlreadySentEditKept" : "someAlreadySent";
      await expect.element(noticeIn(window, notice), { timeout: 10_000 }).toBeVisible();
      await expect.element(queueIn(window)).not.toBeInTheDocument();
      await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
      await expect.element(messageBoxIn(window)).toHaveValue(kept ? box : "My own");
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
      expect(requestsNamed("RemoveQueuedMessage")).toHaveLength(2);
    },
  );
});

describe("Resume and Clear all whose connection is lost", () => {
  it.each([
    { cut: "before the Host has it", what: "lost", turnsBefore: 1 },
    { cut: "after the Host has it", what: "closesAfter", turnsBefore: 2 },
  ] as const)(
    "Resume goes out again under its id when that is $cut, stays disabled meanwhile, and is carried out once",
    async ({ turnsBefore, what }) => {
      const { all, host, next, playUntil, sessionId, window } = await sessionWithHeldQueue(
        (answered) => [answered, "Behind it."],
      );
      shell.trouble = { name: "ResumeQueue", what, times: 1 };
      shell.held = "Both";
      await cutOff(async () => {
        await wholeQueueIn(window, "resume").click();
        await expect.poll(() => requestsNamed("ResumeQueue")).toHaveLength(1);
        if (what === "lost") {
          shell.socket?.close();
        }
      });
      await expect
        .poll(async () => (await savedSession(host, sessionId()))?.turns.length)
        .toBe(turnsBefore);
      await expect.element(wholeQueueIn(window, "resume")).toBeDisabled();
      await expect.element(wholeQueueIn(window, "clearAll")).toBeDisabled();

      shell.unreachable = false;
      await expect.poll(() => requestsNamed("ResumeQueue"), { timeout: 10_000 }).toHaveLength(2);
      letThrough();

      await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
      await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
      const [first, again] = requestsNamed("ResumeQueue");
      expect(again).toEqual(first);
      const saved = await playUntil((now) => now.turns.length === 2);
      expect(userMessagesIn(saved)).toHaveLength(2);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("both are off for 30 s after a Resume was cut off, and no longer; the next one says why it is not done until the first releases the queue", async () => {
    const { all, host, next, playUntil, sessionId, window } = await sessionWithHeldQueue(
      (answered) => [answered, "Behind it."],
    );
    shell.trouble = { name: "ResumeQueue", what: "lost", times: 1 };
    await cutOff(async () => {
      await wholeQueueIn(window, "resume").click();
      await expect.poll(() => requestsNamed("ResumeQueue")).toHaveLength(1);
      shell.socket?.close();
    });

    await passTheWait(() => {
      expect(wholeQueueIn(window, "resume").element()).toBeDisabled();
      expect(wholeQueueIn(window, "clearAll").element()).toBeDisabled();
    });

    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
    await wholeQueueIn(window, "resume").click();
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.queue.notResumed.unreachable"));
    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
    expect(await waitingAtHost(host, sessionId())).toEqual({
      held: true,
      texts: [next, "Behind it."],
    });
    shell.unreachable = false;
    await expect.poll(() => requestsNamed("ResumeQueue"), { timeout: 10_000 }).toHaveLength(2);

    await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
    const saved = await playUntil((now) => now.turns.length === 2);
    expect(userMessagesIn(saved)).toHaveLength(2);
    const [first, again, ...more] = requestsNamed("ResumeQueue");
    expect(again).toEqual(first);
    expect(more).toEqual([]);
    expect(requestsNamed("RemoveQueuedMessage")).toEqual([]);
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("Resume says that the Host cannot be reached where it could not be put on the connection for 30 s, and the queue stays paused", async () => {
    const { all, next, window } = await sessionWithHeldQueue((answered) => [answered]);
    shell.unreachable = true;
    shell.closeHeard = { after: "ResumeQueue" };
    shell.socket?.close();
    await wholeQueueIn(window, "resume").click();

    await passTheWait();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.queue.notResumed.unreachable"));
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: next }]);
    await expect.element(wholeQueueIn(window, "resume")).toBeEnabled();
  });

  it("a removal of Clear all is not asked again", async () => {
    const { all, host, sessionId, window } = await sessionWithHeldQueue(() => ["One."]);
    loseOnItsWay("RemoveQueuedMessage");

    await wholeQueueIn(window, "clearAll").click();

    await expectNotAskedAgain("RemoveQueuedMessage");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.queue.notAllAnswered"));
    await expect.poll(() => linesIn(all)).toEqual(["One."]);
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
    expect(await waitingAtHost(host, sessionId())).toEqual({ held: true, texts: ["One."] });
  });

  it("Clear all says no more that nothing changed once the page is connected again and holds the queue cleared", async () => {
    const opened = await sessionWithHeldQueue(() => ["One.", "Two."]);
    const { all, window } = opened;
    shell.held = "Both";
    await clearAllUnanswered(opened, 2);
    await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);

    shell.held = undefined;
    shell.unreachable = false;

    await expect.element(queueIn(window), { timeout: 10_000 }).not.toBeInTheDocument();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(noticeIn(window, "someAlreadySent")).not.toBeInTheDocument();
    expect(requestsNamed("RemoveQueuedMessage")).toHaveLength(2);
  });

  it("Clear all goes on saying that it did not go through while one of its messages still waits, though the Host removed another", async () => {
    const { all, host, sessionId, window } = await sessionWithHeldQueue(() => ["One.", "Two."]);
    loseOnItsWay("RemoveQueuedMessage");

    await wholeQueueIn(window, "clearAll").click();
    await expect
      .poll(() => waitingAtHost(host, sessionId()))
      .toEqual({ held: true, texts: ["One."] });
    await loseConnection();

    await expect.poll(() => linesIn(all)).toEqual(["One."]);
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.queue.notAllAnswered"));
    await expect.element(noticeIn(window, "someAlreadySent")).not.toBeInTheDocument();
    await expect.element(wholeQueueIn(window, "clearAll")).toBeEnabled();
    expect(requestsNamed("RemoveQueuedMessage")).toHaveLength(2);
  });
});

describe("the caption Not sent", () => {
  it("stands under a Queued Message whose Turn could not start, beside that Turn's notice, and under no other message, also after a reload", async () => {
    const { host, sessionId } = await sessionWithHeldQueue(() => ["Queued one.", "Behind it."]);
    const id = sessionId();
    const hostId = await hostIdOf(host);
    await commands.stopHost(host.url);
    const missing = await startHost({ dataFolder: host.dataFolder, harnessMissing: true });
    const { all, reload, window } = openWindow(addressOf(hostId, id));

    await wholeQueueIn(window, "resume").click();
    const saved = await playUntilIn(
      missing,
      () => id,
    )((now) => now.turns.length === 2 && allTurnsEnded(now));

    const captioned = () =>
      all("[data-kind=UserMessage]").map((bubble) => [
        bubble.getAttribute("data-state"),
        bubble.textContent.endsWith(text("session.message.notSent")),
      ]);
    const both = [
      ["saved", false],
      ["notSent", true],
    ];
    await expect
      .poll(() => ({ captions: captioned(), stops: noticesIn(all).map(({ stop }) => stop) }))
      .toEqual({ captions: both, stops: ["HarnessMissing"] });
    await expect.element(queueHeadIn(window, "paused")).toBeVisible();
    await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
    expect(saved.queue.held).toBe(true);
    await reload();
    await expect.poll(captioned).toEqual(both);

    await sendIn(window, "A message of its own.");
    await expect.poll(captioned).toEqual([...both, ["saved", false]]);
  });
});

describe("Send now whose connection is lost", () => {
  it.each([
    { cut: "before the Host has it", what: "lost", turnsBefore: 1 },
    { cut: "after the Host has it", what: "closesAfter", turnsBefore: 2 },
  ] as const)(
    "goes out again under its id when that is $cut, and is carried out once",
    async ({ turnsBefore, what }) => {
      const { all, host, next, playUntil, sessionId, window } = await sessionWithHeldQueue(
        (answered) => ["Behind it.", answered],
      );
      shell.trouble = { name: "SendQueuedNow", what, times: 1 };
      shell.held = "Both";
      await cutOff(async () => {
        await byPointer.use(window, next, "sendNow");
        await expect.poll(() => requestsNamed("SendQueuedNow")).toHaveLength(1);
        if (what === "lost") {
          shell.socket?.close();
        }
      });
      await expect
        .poll(async () => (await savedSession(host, sessionId()))?.turns.length)
        .toBe(turnsBefore);
      await expect.element(rowControlIn(window, next, "sendNow")).toBeDisabled();

      shell.unreachable = false;
      await expect.poll(() => requestsNamed("SendQueuedNow"), { timeout: 10_000 }).toHaveLength(2);
      letThrough();

      await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);
      await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
      const [first, again] = requestsNamed("SendQueuedNow");
      expect(again).toEqual(first);
      const saved = await playUntil((now) => now.turns.length === 2);
      expect(userMessagesIn(saved)).toHaveLength(2);
      await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
      await expect.element(noticeIn(window, "alreadySent")).not.toBeInTheDocument();
    },
  );

  it("goes out again where another Client removed the message meanwhile, and says that it had been removed", async () => {
    const { all, host, next, sessionId, window } = await sessionWithHeldQueue((answered) => [
      answered,
      "Behind it.",
    ]);
    const queued = (await savedSession(host, sessionId()))?.queue.messages[0];
    const messageId = queued?.id ?? expect.fail("Nothing is queued.");
    shell.trouble = { name: "SendQueuedNow", what: "lost", times: 1 };
    await byPointer.use(window, next, "sendNow");
    await expect.poll(() => requestsNamed("SendQueuedNow")).toHaveLength(1);
    await askHost(host, (client) =>
      client.RemoveQueuedMessage({ sessionId: sessionId(), messageId }),
    );
    await expect.poll(() => linesIn(all)).toEqual(["Behind it."]);

    await loseConnection();

    await expect.element(noticeIn(window, "notQueued")).toBeVisible();
    await expect.element(noticeIn(window, "alreadySent")).not.toBeInTheDocument();
    const [first, again, ...more] = requestsNamed("SendQueuedNow");
    expect(again).toEqual(first);
    expect(more).toEqual([]);
    expect((await savedSession(host, sessionId()))?.turns).toHaveLength(1);
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves the row to the action begun after 30 s without an answer, also as its own answer comes", async () => {
    const { all, host, sessionId, window } = await sessionAtWork();
    await queueByHost(host, sessionId(), ["One.", "/compact"]);
    await expect.poll(() => linesIn(all)).toEqual(["One.", "/compact"]);
    shell.trouble = { name: "SendQueuedNow", what: "lost", times: 1 };
    await cutOff(async () => {
      await byPointer.use(window, "/compact", "sendNow");
      await expect.poll(() => requestsNamed("SendQueuedNow")).toHaveLength(1);
      shell.socket?.close();
    });
    await passTheWait(() =>
      expect(rowControlIn(window, "/compact", "sendNow").element()).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    await expect.element(rowControlIn(window, "/compact", "sendNow")).toBeEnabled();
    shell.held = "Exit";
    shell.unreachable = false;
    const answersHeld = () =>
      shell.heldMessages.flatMap(({ name, tag }) => (tag === "Exit" ? [name] : []));
    await expect.poll(answersHeld, { timeout: 10_000 }).toContain("SendQueuedNow");
    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);

    await byPointer.use(window, "/compact", "moveDown");
    await expect.poll(answersHeld).toContain("MoveQueuedMessage");
    await expect.poll(() => linesIn(all)).toEqual(["One.", "/compact"]);
    letAnswersThrough("SendQueuedNow");

    await expect
      .element(window.getByText("That message moved to the front of the queue.", { exact: true }))
      .toBeVisible();
    await expect.element(rowControlIn(window, "/compact", "sendNow")).toBeDisabled();
    letThrough();
    await expect.element(rowControlIn(window, "/compact", "sendNow")).toBeEnabled();
  });

  it("does not go out again where the Session Record showed the message sent before that", async () => {
    const { all, next, window } = await sessionWithHeldQueue((answered) => [answered]);
    shell.held = "Exit";

    await byPointer.use(window, next, "sendNow");
    await expect.poll(() => linesIn(all)).toEqual([]);
    await loseConnection();
    await loseConnection();

    expect(requestsNamed("SendQueuedNow")).toHaveLength(1);
    await expect.element(regionIn(window).getByText(next, { exact: true })).toBeVisible();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("says that the Host cannot be reached where it could not be put on the connection for 30 s, and the message stays queued", async () => {
    const { all, next, window } = await sessionWithHeldQueue((answered) => [answered]);
    shell.unreachable = true;
    shell.closeHeard = { after: "SendQueuedNow" };
    shell.socket?.close();
    await byPointer.use(window, next, "sendNow");

    await passTheWait();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await expect.poll(() => queuedRowsIn(all)).toEqual([{ state: "waiting", line: next }]);
    await expect.element(rowControlIn(window, next, "sendNow")).toBeEnabled();
  });

  it.each([
    { control: "remove", asks: "RemoveQueuedMessage" },
    { control: "moveUp", asks: "MoveQueuedMessage" },
  ] as const)(
    "a $control is not asked again, and the queue is as the Host has it",
    async (action) => {
      const { all, host, sessionId, window } = await sessionAtWork();
      await queueByHost(host, sessionId(), ["One.", "Two."]);
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);
      loseOnItsWay(action.asks);

      await byPointer.use(window, "Two.", action.control);

      await expectNotAskedAgain(action.asks);
      await expect
        .element(window.getByRole("alert"))
        .toHaveTextContent(text("session.notChanged.unreachable"));
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);
    },
  );

  it.each([
    { control: "remove", asks: "RemoveQueuedMessage", after: ["One."] },
    { control: "moveUp", asks: "MoveQueuedMessage", after: ["Two.", "One."] },
    { control: "edit", asks: "EditQueuedMessage", after: ["One.", "Edited."] },
  ] as const)(
    "a $control the Host carried out is said not to be until the page is connected again",
    async ({ after, asks, control }) => {
      const { all, host, sessionId, window } = await sessionAtWork();
      await queueByHost(host, sessionId(), ["One.", "Two."]);
      await expect.poll(() => linesIn(all)).toEqual(["One.", "Two."]);
      loseItsAnswer(asks);

      await byPointer.use(window, "Two.", control);
      if (control === "edit") {
        await messageBoxIn(window).fill("Edited.");
        await userEvent.keyboard("{Enter}");
      }

      await expectAlertUntilConnected(window, "session.notChanged.unreachable", async () => {
        const saved = await savedSession(host, sessionId());
        const waiting = saved?.queue.messages.map((message) => message.text);
        return JSON.stringify(waiting) === JSON.stringify(after);
      });
      await expect.poll(() => linesIn(all)).toEqual(after);
      expect(timesAsked(asks)).toBe(1);
    },
  );
});
