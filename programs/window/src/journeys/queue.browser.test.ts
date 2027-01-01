import type { SessionId, SessionItem } from "@dm-bench/core/shapes";
import { draftsKeptOf, imagesKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import {
  askHost,
  harnessOf,
  hostIdOf,
  queueByHost,
  savedSession,
} from "../../test-support/asking-the-host.ts";
import { untilDeclared } from "../../test-support/declarations.ts";
import type { RunningHost } from "../../test-support/hosts.ts";
import { imageFilesOf, pickFiles, thumbnailsIn } from "../../test-support/images-on-the-page.ts";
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
import { letAnswersThrough, letMessagesGo, letThrough } from "../../test-support/page-socket.ts";
import {
  byPointer,
  choicesToQueueSent,
  commandEnter,
  expectEnterSays,
  linesIn,
  noticeIn,
  queueHeadIn,
  queueIn,
  queuedRowsIn,
  requestsNamed,
  rowControlIn,
} from "../../test-support/queue-on-the-page.ts";
import {
  backgroundTaskStopped,
  foldersOwnCommand,
  imageDescribed,
  messageIntoTurn,
  pickedModel,
  slashCommands,
  stoppedTurn,
  todoListLong,
} from "../../test-support/recordings.ts";
import {
  allTurnsEnded,
  answerArriving,
  requestWaiting,
  toolRunning,
  turnEnded,
  userMessagesIn,
} from "../../test-support/saved-sessions.ts";
import {
  playUntilIn,
  removedMeanwhile,
  sessionAtWork,
  sessionInWindow,
  sessionWithHeldQueue,
  sessionWithSlashCommands,
  takenMeanwhile,
} from "../../test-support/sessions-in-window.ts";
import type { SessionAtTheHost } from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import { startHost } from "../../test-support/stand-in-shell.ts";
import {
  addressOf,
  afterTwoFrames,
  bubbleOf,
  buttonIn,
  menuRowsIn,
  messageBoxIn,
  noticesIn,
  openWindow,
  regionIn,
  sendButtonIn,
  sendIn,
  sessionIdIn,
  slashMenuIn,
  stopButtonIn,
  tasksDockIn,
} from "../../test-support/window-page.ts";

const docksIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  [...(all("[data-queue-dock]")[0]?.parentElement?.children ?? [])].map(
    (part) =>
      ["data-background-dock", "data-todo-dock", "data-queue-dock"].find((dock) =>
        part.hasAttribute(dock),
      ) ?? (part.querySelector("textarea") === null ? "something else" : "the message box"),
  );

const drawnBubble = ({ id }: SessionItem) =>
  bubbleOf(id)
    ?.outerHTML.replace(id, "its id")
    .replace(bubbleOf(id)?.textContent ?? "", "its text");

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
    await expect
      .element(regionIn(window).getByText(second, { exact: true }))
      .not.toBeInTheDocument();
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
    await expect
      .element(regionIn(window).getByText("Next.", { exact: true }))
      .not.toBeInTheDocument();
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

    await expect.element(queueHeadIn(window, "paused")).toBeVisible();
    await reload();
    await expect.element(queueHeadIn(window, "paused")).toBeVisible();
    await commands.stopHost(host.url);
    const next = await startHost({ dataFolder: host.dataFolder, recording: stoppedTurn });
    const again = openWindow();
    await expect.element(queueHeadIn(again.window, "paused")).toBeVisible();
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

const editingInAHeldQueue = async (queued: (next: string) => ReadonlyArray<string>) => {
  const opened = await sessionWithHeldQueue(queued);
  const { window } = opened;
  await messageBoxIn(window).fill("My own");
  await byPointer.use(window, "One.", "edit");
  await expect.element(messageBoxIn(window)).toHaveValue("One.");
  await messageBoxIn(window).fill("Edited.");
  return { ...opened, box: "My own\n\nEdited." };
};

const removalsAnswered = () =>
  shell.heldMessages.filter(({ name, tag }) => tag === "Exit" && name === "RemoveQueuedMessage");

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
      await expect.poll(() => requestsNamed("ResumeQueue")).toHaveLength(2);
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
      // oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the clock stands still here, and a retry would accept a button that goes off only later
      expect(wholeQueueIn(window, "resume").element()).toBeDisabled();
      // oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the clock stands still here, and a retry would accept a button that goes off only later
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
    await expect.poll(() => requestsNamed("ResumeQueue")).toHaveLength(2);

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

describe("Resume where the Harness is no longer installed", () => {
  it("says so of a Queued Message with a Model picked, and not that the Model is not offered", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: stoppedTurn,
      startUpFrom: pickedModel,
    });
    const id = sessionId();
    await untilDeclared(host, id);
    const [first = ""] = await commands.recordedMessages(stoppedTurn);
    await sendIn(window, first);
    await playUntil(answerArriving);
    const { picks } = await commands.recordedSettings(pickedModel);
    await askHost(host, (client) => client.ChangeSessionSettings({ sessionId: id, picks }));
    await queueByHost(host, id, ["On the picked one."]);
    await stopButtonIn(window).click();
    await playUntil(turnEnded);
    const hostId = await hostIdOf(host);
    await commands.stopHost(host.url);
    const missing = await startHost({ dataFolder: host.dataFolder, harnessMissing: true });
    const again = openWindow(addressOf(hostId, id));

    await wholeQueueIn(again.window, "resume").click();
    const saved = await playUntilIn(
      missing,
      () => id,
    )((now) => now.turns.length === 2 && allTurnsEnded(now));

    expect(picks).toHaveProperty("model");
    expect(saved.turns.map(({ end }) => end?.notSent)).toEqual([null, null]);
    await expect
      .poll(() => noticesIn(again.all).map(({ stop }) => stop))
      .toEqual(["HarnessMissing"]);
  });
});

const namesOfHeldAnswers = () =>
  shell.heldMessages.flatMap(({ name, tag }) => (tag === "Exit" ? [name] : []));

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
      await expect.poll(() => requestsNamed("SendQueuedNow")).toHaveLength(2);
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
      // oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the clock stands still here, and a retry would accept a button that goes off only later
      expect(rowControlIn(window, "/compact", "sendNow").element()).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    await expect.element(rowControlIn(window, "/compact", "sendNow")).toBeEnabled();
    shell.held = "Exit";
    shell.unreachable = false;
    await expect.poll(namesOfHeldAnswers).toContain("SendQueuedNow");
    await expect.poll(() => linesIn(all)).toEqual(["/compact", "One."]);

    await byPointer.use(window, "/compact", "moveDown");
    await expect.poll(namesOfHeldAnswers).toContain("MoveQueuedMessage");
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
