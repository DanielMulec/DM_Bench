import { Schema } from "effect";
import type { Page } from "playwright";

const faultsName = "dmBenchQaFaults";
const heldName = "dm-bench-qa-held";

/** What a journey does to the Window's connection to the Host. It lasts beyond the snippet. */
export interface ConnectionFaults {
  /** Closes every open connection, and gives how many there were. The Window connects again. */
  readonly drop: () => Promise<number>;
  /** Whether each new connection fails, as to a Host that cannot be reached. */
  readonly refuse: (refused: boolean) => Promise<void>;
  /**
   * Keeps back what the Host answers to requests of these names, such as `SendMessage`, also after
   * the page is loaded again.
   */
  readonly hold: (...requests: ReadonlyArray<string>) => Promise<void>;
  /** Hands over all that was kept back, in its order, and holds nothing more. */
  readonly release: () => Promise<number>;
  /** Has the connection close once the next request of that name went out, unanswered. */
  readonly dropAfter: (request: string) => Promise<void>;
}

interface Message {
  readonly _tag?: unknown;
  readonly id?: unknown;
  readonly requestId?: unknown;
  readonly tag?: unknown;
}

// Playwright gives the page this function's source alone, so it uses nothing from outside itself:
// https://playwright.dev/docs/api/class-page#page-add-init-script
const installFaults = (names: { readonly faults: string; readonly held: string }): void => {
  if (names.faults in globalThis) {
    return;
  }
  const Real = globalThis.WebSocket;
  const open = new Set<WebSocket>();
  const cut = new WeakSet<WebSocket>();
  const handedOver = new WeakSet<Event>();
  const dropping = new Set<string>();
  const held = new Set((sessionStorage.getItem(names.held) ?? "").split(" ").filter(Boolean));
  const requested = new WeakMap<WebSocket, Map<unknown, unknown>>();
  let keptBack: Array<() => void> = [];
  let refusing = false;

  // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright gives the page this function's source alone
  const messagesIn = (data: unknown): ReadonlyArray<Message> => {
    try {
      const read: unknown = JSON.parse(String(data));
      return (Array.isArray(read) ? read : [read]).filter(
        (each): each is Message => typeof each === "object" && each !== null,
      );
    } catch {
      return [];
    }
  };

  const handOver = (socket: WebSocket, messages: ReadonlyArray<Message>) => {
    if (cut.has(socket) || messages.length === 0) {
      return;
    }
    const event = new MessageEvent("message", { data: JSON.stringify(messages) });
    handedOver.add(event);
    socket.dispatchEvent(event);
  };
  const close = (socket: WebSocket) => {
    cut.add(socket);
    open.delete(socket);
    socket.close(4000);
  };

  globalThis.WebSocket = class extends Real {
    constructor(url: string | URL, protocols?: string | Array<string>) {
      super(refusing ? new URL("/refused-by-qa", url) : url, protocols);
      requested.set(this, new Map());
      this.addEventListener("open", () => open.add(this));
      this.addEventListener("close", () => open.delete(this));
      this.addEventListener("message", (event) => {
        if (handedOver.has(event)) {
          return;
        }
        if (cut.has(this)) {
          event.stopImmediatePropagation();
          return;
        }
        const messages = messagesIn(event.data);
        const isHeld = ({ requestId }: Message) =>
          held.has(String(requested.get(this)?.get(requestId)));
        const back = messages.filter(isHeld);
        if (back.length > 0) {
          event.stopImmediatePropagation();
          keptBack.push(() => handOver(this, back));
          handOver(
            this,
            messages.filter((message) => !isHeld(message)),
          );
        }
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]) {
      super.send(data);
      const requests = messagesIn(data).filter(({ _tag }) => _tag === "Request");
      for (const { id, tag } of requests) {
        requested.get(this)?.set(id, tag);
      }
      if (requests.some(({ tag }) => dropping.delete(String(tag)))) {
        close(this);
      }
    }
  };

  Object.assign(globalThis, {
    [names.faults]: {
      drop: () => {
        const closing = [...open];
        closing.forEach(close);
        return closing.length;
      },
      refuse: (refused: boolean) => {
        refusing = refused;
      },
      hold: (...requests: ReadonlyArray<string>) => {
        for (const request of requests) {
          held.add(request);
        }
        sessionStorage.setItem(names.held, [...held].join(" "));
      },
      release: () => {
        const handing = keptBack;
        keptBack = [];
        held.clear();
        sessionStorage.removeItem(names.held);
        for (const hand of handing) {
          hand();
        }
        return handing.length;
      },
      dropAfter: (request: string) => {
        dropping.add(request);
      },
    },
  });
};

const readCount = Schema.decodeUnknownSync(Schema.Int);

/** The faults on the Window's page, which is loaded again where it has none yet. */
export const faultsOn = async (
  page: Pick<Page, "addInitScript" | "evaluate" | "reload">,
): Promise<ConnectionFaults> => {
  await page.addInitScript(installFaults, { faults: faultsName, held: heldName });
  if ((await page.evaluate<unknown>(`typeof ${faultsName}`)) === "undefined") {
    await page.reload();
  }
  const call = (name: keyof ConnectionFaults, ...given: ReadonlyArray<boolean | string>) =>
    page.evaluate<unknown>(`${faultsName}.${name}(...${JSON.stringify(given)})`);
  return {
    drop: async () => readCount(await call("drop")),
    refuse: async (refused) => void (await call("refuse", refused)),
    hold: async (...requests) => void (await call("hold", ...requests)),
    release: async () => readCount(await call("release")),
    dropAfter: async (request) => void (await call("dropAfter", request)),
  };
};
