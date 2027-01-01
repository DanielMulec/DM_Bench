import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import {
  askHost,
  harnessOf,
  hostIdOf,
  savedSession,
  sessionsOf,
  settingsOfSession,
} from "../../test-support/asking-the-host.ts";
import { settingsTold, untilDeclared } from "../../test-support/declarations.ts";
import type { RunningHost } from "../../test-support/hosts.ts";
import { expectEnterSays, queueIn, queuedRowsIn } from "../../test-support/queue-on-the-page.ts";
import {
  continuedTurn,
  pickedModel,
  stoppedTurn,
  subagent,
} from "../../test-support/recordings.ts";
import {
  allTurnsEnded,
  answerArriving,
  answerOf,
  itsCommandRuns,
  toolCallIn,
  turnEnded,
  userMessagesIn,
  workedLineFor,
} from "../../test-support/saved-sessions.ts";
import { playUntilIn, sessionInWindow } from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import { startHost } from "../../test-support/stand-in-shell.ts";
import {
  addressOf,
  answerIn,
  app,
  buttonIn,
  fromTheEndOf,
  messageBoxIn,
  modePicked,
  newSessionIn,
  nextMessageLine,
  noticesIn,
  openWindow,
  permissionModeIn,
  pickFolderIn,
  pickIn,
  pickedIn,
  pickerIn,
  planSwitchIn,
  regionIn,
  scrollListTo,
  scrollRangeOf,
  sendButtonIn,
  sendIn,
  sessionIdIn,
  shownText,
  stopButtonIn,
  turnIn,
  visibleText,
} from "../../test-support/window-page.ts";

const toolCalls = "tool-calls";

const answerBeforeWork = "answer-before-work";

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

const settingsOf = async (host: RunningHost, sessionId: SessionId) => {
  const head = await settingsTold(host, sessionId);
  if (head._tag === "None") {
    throw new Error("The Host told nothing of the Session's settings.");
  }
  return head.value;
};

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
    await expect.element(region.getByRole("listitem")).toHaveLength(4);
    await expect.element(region.getByRole("table")).toBeVisible();
    await expect.element(region.getByRole("row")).toHaveLength(3);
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
    await expect
      .element(region.getByRole("link", { name: "Example Domain" }))
      .not.toBeInTheDocument();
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
    await expect.element(stopButtonIn(again.window)).not.toBeInTheDocument();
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
    await expect.element(stopButtonIn(window)).not.toBeInTheDocument();
    await sendIn(window, task);

    await expect.element(stopButtonIn(window)).toBeVisible();
    await expect.element(sendButtonIn(window)).not.toBeInTheDocument();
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

const denyingIn = (window: FrameLocator) => async () => {
  const deny = buttonIn(window, "session.request.deny").query();
  if (deny !== null && !deny.hasAttribute("disabled")) {
    await buttonIn(window, "session.request.deny").click();
  }
};

const workingLineIn = (window: FrameLocator) =>
  turnIn(window).getByText(
    new RegExp(
      `^(?:${text("session.working")}|${text("session.workingFor", { duration: ".+" })})$`,
      "u",
    ),
  );

describe("the work of a Turn in the session view", () => {
  it("shows thinking and each tool call as rows while the Turn runs, a tool call with its tool's name and what it was asked", async () => {
    const { playUntil, rows, window } = await sessionInWindow({ recording: toolCalls });
    await sendIn(window, await commands.recordedMessage(toolCalls));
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
    await expect.element(workingLineIn(window)).not.toBeInTheDocument();

    await line.click();

    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => rows().every((row) => row.visible)).toBe(true);

    await line.click();

    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rows().filter((row) => row.visible)).toEqual([]);
  });

  it("keeps a finished Turn's answer below the line when a tool call and a todo update followed it, which fold with the work before it", async () => {
    const { all, items, playUntil, rows, window } = await sessionInWindow({
      recording: answerBeforeWork,
    });
    await sendIn(window, await commands.recordedMessage(answerBeforeWork));
    const withAnswer = await playUntil((saved) => answerOf(saved.items)?.closing === "completed");
    expect(turnEnded(withAnswer)).toBe(false);
    const answer = answerOf(withAnswer.items);

    const finished = await playUntil(turnEnded);

    const place = finished.items.findIndex((item) => item.id === answer?.id);
    const after = finished.items.slice(place + 1);
    expect(after.map((item) => item.content._tag)).toEqual(["ToolCall", "TodoList"]);
    const line = window.getByRole("button", { name: workedLineFor(finished) });
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(turnIn(window).getByText(/each hold their own letter and nothing else\.$/u))
      .toBeVisible();
    await expect.poll(() => items().at(-1)?.id).toBe(answer?.id);
    const work = () => [
      ...rows().map((row) => row.visible),
      ...all("[data-kind=TodoList]").map((list) => list.checkVisibility()),
    ];
    await expect.poll(() => work().length > 0 && work().every((visible) => !visible)).toBe(true);

    await line.click();

    await expect.poll(() => rows().length > 0 && work().every(Boolean)).toBe(true);
    await expect
      .poll(() =>
        items()
          .slice(-3)
          .map((item) => item.id),
      )
      .toEqual([...after.map((item) => item.id), answer?.id]);
    await expect.poll(() => items().filter((item) => item.id === answer?.id).length).toBe(1);
  });

  it("keeps the last text of a Turn the user stopped below the line, above the notice, when a command ran after it", async () => {
    const { all, host, playUntil, rows, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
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
    const playOn = playUntilIn(back, sessionId);
    const atWork = await playOn(({ items, turns }) => {
      const [said, command] = items.slice(-2);
      return (
        turns.length === 2 &&
        said?.content._tag === "AnswerText" &&
        said.closing === "completed" &&
        command?.content._tag === "ToolCall" &&
        command.closing === null
      );
    });
    const [last, command] = atWork.items.slice(-2);
    await expect.poll(() => rows().at(-1)).toMatchObject({ id: command?.id, visible: true });

    await stopButtonIn(window).click();
    await playOn(allTurnsEnded);

    await expect
      .element(window.getByRole("button", { name: /^Worked for/u }).last())
      .toHaveAttribute("aria-expanded", "false");
    await expect
      .poll(() =>
        all("[data-item-id], [data-turn-end]")
          .slice(-2)
          .map((each) => ({
            is: each.getAttribute("data-item-id") ?? each.getAttribute("data-turn-end"),
            visible: each.checkVisibility(),
          })),
      )
      .toEqual([
        { is: last?.id, visible: true },
        { is: "interrupted", visible: true },
      ]);
    await expect.poll(() => rows().at(-1)).toMatchObject({ id: command?.id, visible: false });
    await expect.poll(() => rows().every((row) => !row.visible)).toBe(true);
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
    await expect.poll(() => scrollRangeOf(list())).toBeGreaterThan(300);
    await expect.element(latest).not.toBeInTheDocument();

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
    await expect.element(again.window.getByRole("alert")).not.toBeInTheDocument();
  });
});

const usageLimit = "usage-limit";

const conversationGone = "conversation-gone";

const resetsAt = Date.UTC(2026, 11, 27, 6);

const hour = 60 * 60 * 1000;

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
    await expect
      .element(regionIn(window).getByText(text("session.turn.failedWithoutWords")))
      .not.toBeInTheDocument();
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

  for (const [what, recording, words] of [
    [
      "the Harness was refused access, where signing in helps nobody",
      "access-refused",
      "API Error: 403 Your organization does not allow this request.",
    ],
    [
      "a request was refused while extra usage covers the limit",
      "usage-limit-extra-usage",
      "API Error: Request rejected (429) · Too many requests at once.",
    ],
  ] as const) {
    it(`says only that the Turn failed, in the Harness's own words, when ${what}, also after a reload`, async () => {
      const { all, host, playUntil, sessionId, window } = await sessionInWindow({ recording });
      await sendIn(window, await commands.recordedMessage(recording));

      await playUntil(turnEnded);

      const isPlainFailureIn = async (shown: FrameLocator, page: typeof all) => {
        await expect.element(regionIn(shown).getByText(text("session.turn.failed"))).toBeVisible();
        await expect.element(regionIn(shown).getByText(words, { exact: true })).toBeVisible();
        await expect.poll(() => page("[data-turn-end=failed]")).toHaveLength(1);
        await expect.poll(() => noticesIn(page)).toEqual([]);
      };
      await isPlainFailureIn(window, all);
      const again = openWindow(addressOf(await hostIdOf(host), sessionId()));
      await isPlainFailureIn(again.window, again.all);
    });
  }

  it("says that the Harness Conversation is gone and names the setting; a further message says the same, and the button starts and opens a new Session in the same Project, while the old one stays readable", async () => {
    const { address, all, host, playUntil, window } = await sessionInWindow({
      recording: conversationGone,
    });
    const harness = await harnessOf(host);
    const [first = "", second = "", further = ""] =
      await commands.recordedMessages(conversationGone);
    await sendIn(window, first);
    await playUntil(allTurnsEnded);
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

    await expect.poll(() => all("[data-session-settings]").length).toBe(1);
    await expect.element(permissionModeIn(window)).not.toBeInTheDocument();
    await expect.element(planSwitchIn(window)).not.toBeInTheDocument();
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
    await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked("fullAccess"));
    await expect.element(modelIn(window)).not.toBeInTheDocument();
    await expect.element(thinkingLevelIn(window)).not.toBeInTheDocument();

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
    await expect.element(modelIn(window)).not.toBeInTheDocument();
    await expect.element(thinkingLevelIn(window)).not.toBeInTheDocument();
  });
});
