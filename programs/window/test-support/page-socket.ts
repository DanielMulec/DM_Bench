import { shell } from "./shell-state.ts";

/** Hands the page what the Host sent it while held, in its order, and holds no more. */
export const letThrough = () => {
  shell.held = undefined;
  for (const { handOn } of shell.heldMessages.splice(0)) {
    handOn();
  }
};

/** As `letThrough`, but the answers to requests still wait. */
export const letStreamsThrough = () => {
  shell.held = "Exit";
  const waiting = Map.groupBy(shell.heldMessages, ({ tag }) => tag === "Chunk");
  shell.heldMessages = waiting.get(false) ?? [];
  for (const { handOn } of waiting.get(true) ?? []) {
    handOn();
  }
};

/** Hands the page the answers to its requests of that name, and holds all else as before. */
export const letAnswersThrough = (name: string) => {
  const isOne = (held: (typeof shell.heldMessages)[number]) =>
    held.tag === "Exit" && held.name === name;
  const answers = shell.heldMessages.filter(isOne);
  shell.heldMessages = shell.heldMessages.filter((held) => !isOne(held));
  for (const { handOn } of answers) {
    handOn();
  }
};

/** Lets the messages the page sent go to the Host, and holds none any more. */
export const letMessagesGo = () => {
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
export const namesByRpcId = new Map<unknown, string>();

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

const isList = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value);

const messagesIn = (data: string): ReadonlyArray<unknown> => {
  const parsed: unknown = JSON.parse(data);
  return isList(parsed) ? parsed : [parsed];
};

const withOneMoreItem = (message: string): string =>
  JSON.stringify(
    JSON.parse(message, (_key, value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      "_tag" in value &&
      value._tag === "WholeSession" &&
      "items" in value &&
      isList(value.items)
        ? { ...value, items: [...value.items, shell.besideItsItems] }
        : value,
    ),
  );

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

export const hearClose = () => {
  const { heldClose } = shell;
  shell.closeHeard = "atOnce";
  shell.heldClose = undefined;
  heldClose?.();
};

const requestsWithoutAnId = new Set([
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
      if (!requestsWithoutAnId.has(name)) {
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
export const holdingStreams = (Native: typeof WebSocket): typeof WebSocket =>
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
