import { Allow, SessionItemId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import {
  askHost,
  harnessOf,
  savedSession,
  settingsOfSession,
} from "../../test-support/asking-the-host.ts";
import { untilDeclared } from "../../test-support/declarations.ts";
import { letThrough } from "../../test-support/page-socket.ts";
import {
  choicesToQueueSent,
  expectEnterSays,
  queuedRowsIn,
} from "../../test-support/queue-on-the-page.ts";
import {
  foldersOwnCommand,
  fullAccessWrite,
  messageIntoTurn,
  permissionAllowed,
  slashCommands,
} from "../../test-support/recordings.ts";
import {
  allTurnsEnded,
  answerOf,
  toolRunning,
  turnEnded,
  turnRunsAtItsToolCall,
  userMessagesIn,
  workedLineFor,
} from "../../test-support/saved-sessions.ts";
import {
  sessionInWindow,
  sessionWithSlashCommands,
  turnInAnotherModeThanTheBox,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import {
  afterTwoFrames,
  bubbleOf,
  cutShort,
  headIn,
  menuRowsIn,
  messageBoxIn,
  modePicked,
  nextMessageLine,
  permissionModeIn,
  pickIn,
  planSwitchIn,
  regionIn,
  requestCardIn,
  rowIn,
  sendButtonIn,
  sendIn,
  slashMenuIn,
  stopButtonIn,
} from "../../test-support/window-page.ts";

const messageNotTaken = "message-not-taken";

const turnStateAround = (id: string | undefined) =>
  bubbleOf(id)?.closest("[data-turn]")?.getAttribute("data-state");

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
    // oxlint-disable-next-line dm-bench/no-unpolled-page-read -- the two frames were the wait, and a retry would accept a line that goes away later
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
    await expect
      .element(regionIn(window).getByText("one more", { exact: true }))
      .not.toBeInTheDocument();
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

const openingsTold = () => shell.requests.filter((name) => name === "TellSlashMenuOpened").length;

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

  it("narrows as the name is typed: names that begin with it first, other names among them, then names that contain it, then names that hold its letters in order, then descriptions, the first active, which Enter writes; with no match it says so, and Enter sends the message as typed, a name the menu does not hold, in the monospace font", async () => {
    const { all, host, sessionId, window } = await sessionWithSlashCommands();

    await messageBoxIn(window).fill("/SET");

    await expect
      .poll(() => {
        const { active, names } = menuRowsIn(all);
        return { active, first: names.slice(0, 8) };
      })
      .toEqual({
        active: 0,
        first: [
          "/config",
          "/auto-mode-setup",
          `/${foldersOwnCommand}`,
          "/run-skill-generator",
          "/security-review",
          "/usage-credits",
          "/list-agents",
          "/goal",
        ],
      });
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

  it("puts the name that was typed first and active where the Harness lists a longer one before it, and Enter writes it; a name is also found with letters left out", async () => {
    const { all, host, sessionId, window } = await sessionInWindow({
      recording: slashCommands,
      usersOwnCommands: ["review-all", "review"],
    });
    await untilDeclared(host, sessionId(), ({ slashCommands: declared }) => {
      const names = declared.map(({ name }) => name);
      return names.includes("review-all") && names.indexOf("review-all") < names.indexOf("review");
    });

    await messageBoxIn(window).fill("/rvw");
    await expect
      .poll(() => menuRowsIn(all))
      .toEqual({
        names: ["/ultrareview", "/security-review", "/review-all", "/review"],
        active: 0,
      });

    await messageBoxIn(window).fill("/review");
    await expect
      .poll(() => {
        const { active, names } = menuRowsIn(all);
        return { active, first: names.slice(0, 4) };
      })
      .toEqual({
        active: 0,
        first: ["/review", "/review-all", "/ultrareview", "/security-review"],
      });
    await userEvent.keyboard("{Enter}");

    await expect.element(messageBoxIn(window)).toHaveValue("/review ");
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    const saved = await savedSession(host, sessionId());
    expect(saved).toBeDefined();
    expect(userMessagesIn(saved)).toEqual([]);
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

  it("lists a command added while no Turn ever ran once the list is five minutes old: the older list shows as the menu opens, and the command comes into the open menu with the row arrowed to still active", async () => {
    const { all, host, told, window } = await sessionWithSlashCommands();
    const before = told.declared.slashCommands
      .filter(({ name }) => name !== "clear")
      .map(({ name }) => `/${name}`);
    await commands.addUsersOwnCommand(host.url, "just-added");

    await messageBoxIn(window).fill("/");
    await expect.poll(() => menuRowsIn(all)).toEqual({ names: before, active: 0 });
    await commands.advanceClock(host.url, 60_000);
    expect(menuRowsIn(all).names).toEqual(before);
    await userEvent.keyboard("{Escape}");
    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    await messageBoxIn(window).fill("");
    await commands.advanceClock(host.url, 5 * 60_000);

    await messageBoxIn(window).fill("/");
    await expect.element(slashMenuIn(window)).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => menuRowsIn(all)).toEqual({ names: before, active: 1 });

    await expect
      .poll(async () => {
        await commands.advanceClock(host.url, 1000);
        return menuRowsIn(all);
      })
      .toEqual({ names: [...before, "/just-added"], active: 1 });
  });

  it("tells the Host once that the user opened it, not for each letter, also while no Slash Command is known", async () => {
    const { view, window } = await sessionInWindow({ recording: "tool-calls" });
    await messageBoxIn(window).fill("no command");
    await afterTwoFrames(view());
    expect(openingsTold()).toBe(0);
    await messageBoxIn(window).fill("/");
    await expect.poll(openingsTold).toBe(1);
    await userEvent.keyboard("co");
    await expect.element(messageBoxIn(window)).toHaveValue("/co");
    await afterTwoFrames(view());

    await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    expect(openingsTold()).toBe(1);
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
    await expect.poll(namesWithout).toEqual(["/new-feature"]);
    await expect.element(heldBackNoticeIn(withoutOwn.window, "new")).toBeInTheDocument();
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
    await expect.element(heldBackNoticeIn(withOwn.window, "new")).not.toBeInTheDocument();
  });

  it("offers no command whose description alone holds the word of /clear, /new or /reset, or whose name only holds its letters in order, beside their notice, and keeps each in the message box on the arrow keys, Tab and Enter", async () => {
    const { all, host, sessionId, window } = await sessionInWindow({
      recording: slashCommands,
      usersOwnCommands: [
        { name: "wayfinder", description: "Plan a route until the destination is clear" },
        { name: "tidy", description: "Start a new branch and reset it to main" },
        { name: "cloud-search", description: "Look through the logs" },
      ],
    });
    const told = await untilDeclared(host, sessionId());
    await messageBoxIn(window).fill("/wayf");
    await expect.poll(() => menuRowsIn(all).names).toEqual(["/wayfinder"]);
    await messageBoxIn(window).fill("/clea");
    await expect.poll(() => menuRowsIn(all).names).toContain("/cloud-search");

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
