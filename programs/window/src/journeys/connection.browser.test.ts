import { ClientRequestId } from "@dm-bench/core/shapes";
import { draftsKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import {
  askHost,
  hostHolds,
  queueByHost,
  savedSession,
  settingsOfSession,
  titleAtHost,
} from "../../test-support/asking-the-host.ts";
import {
  draftKeptOf,
  pickFiles,
  theCircle,
  thumbnailsIn,
} from "../../test-support/images-on-the-page.ts";
import {
  cutOff,
  expectAlertUntilConnected,
  expectNotAskedAgain,
  loseConnection,
  loseItsAnswer,
  loseOnItsWay,
  passTheWait,
  timesAsked,
} from "../../test-support/lost-connections.ts";
import { passTime } from "../../test-support/page-clock.ts";
import { hearClose, letStreamsThrough, letThrough } from "../../test-support/page-socket.ts";
import {
  choicesToQueueSent,
  commandEnter,
  messagesSent,
  queuedRowsIn,
} from "../../test-support/queue-on-the-page.ts";
import {
  backgroundTaskStopped,
  imageDescribed,
  permissionAllowed,
} from "../../test-support/recordings.ts";
import {
  requestWaiting,
  requestsIn,
  turnEnded,
  userMessagesIn,
} from "../../test-support/saved-sessions.ts";
import {
  renamedByHost,
  sessionAtWork,
  sessionInWindow,
  throughBothTurns,
  twoSessionsInWindow,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import {
  bubbleOf,
  buttonIn,
  confirmDelete,
  deleteInMenu,
  messageBoxIn,
  modePicked,
  permissionModeIn,
  pickIn,
  planSwitchIn,
  regionIn,
  renameInMenu,
  requestCardIn,
  sendIn,
  stopButtonIn,
  switchTo,
  tasksDockLineIn,
  tasksListedIn,
  titleFieldIn,
} from "../../test-support/window-page.ts";

const passTheWaitUnconnected = async (whileItLasts?: () => void) => {
  await passTheWait(whileItLasts);
  await expect.poll(() => shell.longTimers.size).toBe(0);
  await passTime(60_000);
};

const closeBeforeTheMessage = () => {
  shell.unreachable = true;
  shell.closeHeard = { after: "SendMessage" };
  shell.socket?.close();
};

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

const stateOfTheFirstSent = () => bubbleOf(messagesSent()[0]?.id)?.dataset["state"];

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
      // oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the clock stands still here, and a retry would accept a line that goes away later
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
      await expect.poll(messagesSent).toHaveLength(2);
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
    await passTheWaitUnconnected(() => expect(stateOfTheFirstSent()).toBe("sending"));

    await expect.poll(stateOfTheFirstSent).toBe("sending");
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    expect(messagesSent()).toHaveLength(1);

    shell.unreachable = false;
    await expect.poll(messagesSent).toHaveLength(3);
    await loseConnection();
    await expect.poll(stateOfTheFirstSent).toBe("saved");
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
    await expect
      .element(regionIn(window).getByText("Next.", { exact: true }))
      .not.toBeInTheDocument();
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
      await expect.poll(messagesSent).toHaveLength(3);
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

describe("the controls for a Session's settings after the connection was lost and came back", () => {
  it("show the user's own change and another Client's, also after a second loss", async () => {
    const { host, sessionId, window } = await sessionInWindow();
    for (const plan of [true, false]) {
      await loseConnection();
      await planSwitchIn(window).click();

      await expect.poll(async () => (await settingsOfSession(host, sessionId()))?.plan).toBe(plan);
      await expect.element(planSwitchIn(window)).toHaveAttribute("aria-checked", String(plan));
    }

    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: sessionId(), permissionMode: "approveForMe" }),
    );

    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("approveForMe"));
  });
});

describe("the frame's alert that the Host cannot be reached", () => {
  it("says so in DM Bench's words alone, and goes by itself once the page is connected again", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    await cutOff();
    await renameInMenu(window, "Tea notes");
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Coffee notes{Enter}");
    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent("DM Bench cannot reach its Host.");

    shell.unreachable = false;

    await expect.element(window.getByRole("alert"), { timeout: 10_000 }).not.toBeInTheDocument();
    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");
  });
});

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
    await expect
      .poll(() => tasksListedIn(all).map((row) => row.split(" | ")[0]))
      .toEqual(["running", "running"]);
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

  it("a change of the Session's settings the Host saved is said not to be until the page is connected again", async () => {
    const { host, sessionId, window } = await sessionInWindow();
    const before = timesAsked("ChangeSessionSettings");
    loseItsAnswer("ChangeSessionSettings");

    await planSwitchIn(window).click();

    await expectAlertUntilConnected(
      window,
      "session.notChanged.unreachable",
      async () => (await settingsOfSession(host, sessionId()))?.plan === true,
    );
    await expect.element(planSwitchIn(window)).toBeChecked();
    expect(timesAsked("ChangeSessionSettings")).toBe(before + 1);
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
