import { Allow } from "@dm-bench/core/shapes";
import { draftsKeptOf, imagesKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";

import { askHost, queueByHost, savedSession } from "../../test-support/asking-the-host.ts";
import {
  holdStoring,
  pickFiles,
  theCircle,
  thumbnailsIn,
} from "../../test-support/images-on-the-page.ts";
import { letThrough } from "../../test-support/page-socket.ts";
import {
  byPointer,
  commandEnter,
  linesIn,
  messagesSent,
  noticeIn,
  queueHeadIn,
  queuedRowIn,
  queuedRowsIn,
  requestsNamed,
  rowControlIn,
  waysToUse,
} from "../../test-support/queue-on-the-page.ts";
import type { RowControl } from "../../test-support/queue-on-the-page.ts";
import {
  imageIntoTurn,
  messageIntoTurn,
  permissionAllowed,
  slashCommands,
  slashCompact,
  stoppedTurn,
} from "../../test-support/recordings.ts";
import {
  answerArriving,
  requestWaiting,
  toolRunning,
  turnEnded,
  userMessagesIn,
} from "../../test-support/saved-sessions.ts";
import {
  removedMeanwhile,
  sessionAtWork,
  sessionInWindow,
  sessionWithHeldQueue,
  sessionWithSlashCommands,
  takenMeanwhile,
  turnInAnotherModeThanTheBox,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import {
  buttonIn,
  messageBoxIn,
  openWindow,
  regionIn,
  requestCardIn,
  sendButtonIn,
  sendIn,
  slashMenuIn,
  stopButtonIn,
} from "../../test-support/window-page.ts";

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

  it.each([
    { how: "another Client removes it", runs: false },
    { how: "its own Turn starts", runs: true },
  ])(
    "the line that a Slash Command moved to the front goes once $how, though another message still waits",
    async ({ runs }) => {
      const { all, host, playUntil, sessionId, window } = await sessionAtWork(slashCompact);
      const [, compact = "", last = ""] = await commands.recordedMessages(slashCompact);
      await queueByHost(host, sessionId(), [last, compact]);
      await byPointer.use(window, compact, "sendNow");
      await expect.poll(() => linesIn(all)).toEqual([compact, last]);
      await expect.element(noticeIn(window, "waitsInFront")).toBeVisible();

      await (runs
        ? playUntil((saved) => saved.turns.length === 2)
        : removedMeanwhile({ host, sessionId }, compact));

      await expect.poll(() => linesIn(all)).toEqual([last]);
      await expect.element(noticeIn(window, "waitsInFront")).not.toBeInTheDocument();
    },
  );

  it.each(
    waysToUse.flatMap(({ use, way }) =>
      (["sendNow", "remove"] as const).map((control) => ({ control, use, way })),
    ),
  )(
    "$control $way hands the focus to the message box, whose text stays, as its row goes",
    async ({ control, use }) => {
      const { all, host, sessionId, window } = await sessionAtWork(messageIntoTurn);
      await queueByHost(host, sessionId(), ["One.", "Two."]);
      await messageBoxIn(window).fill("Mine");

      await use(window, "One.", control);

      await expect.poll(() => linesIn(all)).toEqual(["Two."]);
      await expect.element(messageBoxIn(window)).toHaveFocus();
      await expect.element(messageBoxIn(window)).toHaveValue("Mine");
    },
  );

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
    await expect.element(queueHeadIn(window, "queued")).toHaveFocus();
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
