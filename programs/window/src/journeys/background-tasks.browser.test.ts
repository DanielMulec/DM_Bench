import type { SessionItem, Turn } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import { harnessOf, savedSession, settingsOfSession } from "../../test-support/asking-the-host.ts";
import { backgroundTaskStopped, todoListLong } from "../../test-support/recordings.ts";
import {
  allTurnsEnded,
  openTasksIn,
  requestWaiting,
  turnEnded,
  workedDurationOf,
  workedLineFor,
} from "../../test-support/saved-sessions.ts";
import { sessionInWindow, throughBothTurns } from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import { startHost } from "../../test-support/stand-in-shell.ts";
import {
  answerIn,
  buttonIn,
  messageBoxIn,
  modePicked,
  openWindow,
  permissionModeIn,
  pickIn,
  pickerIn,
  planSwitchIn,
  regionIn,
  requestCardIn,
  sendButtonIn,
  sendIn,
  stopButtonIn,
  tasksDockIn,
  tasksDockLineIn,
  tasksListedIn,
  turnIn,
} from "../../test-support/window-page.ts";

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

const backgroundTurnStopped = "background-turn-stopped";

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

  it("shows two tasks running once no Turn runs, with no Stop in the message box; opened, a row per task with Stop, and no other control but the one that folds it", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });

    const ended = await throughBothTurns(window, playUntil);

    expect(openTasksIn(ended)).toHaveLength(2);
    await expect.poll(() => stopButtonIn(window).query()).toBeNull();
    await expect
      .element(tasksDockLineIn(window))
      .toHaveAccessibleName(text("session.backgroundTasks.running", { count: "2" }));
    await expect.element(tasksDockLineIn(window)).toHaveAttribute("aria-expanded", "false");

    await tasksDockLineIn(window).click();

    await expect.element(tasksDockLineIn(window)).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(tasksDockLineIn(window))
      .toHaveAccessibleName(text("session.backgroundTasks"));
    const kind = text("session.task.command");
    const stop = text("session.backgroundTasks.stop");
    await expect
      .poll(() => tasksListedIn(all).map((row) => row.replace(/ \| [\dhms ]+ \| /u, " | time | ")))
      .toEqual([
        `running | Sleep 301 seconds in background | ${kind} | time | ${stop}`,
        `running | Sleep 300 seconds in background | ${kind} | time | ${stop}`,
      ]);
    await expect.poll(() => tasksDockIn(window).getByRole("button").elements()).toHaveLength(3);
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

  it("Stop on each of two tasks empties the list, the line goes, and the Model stays open", async () => {
    const { all, playUntil, window } = await sessionInWindow({ recording: backgroundTaskStopped });
    await throughBothTurns(window, playUntil);
    await tasksDockLineIn(window).click();

    for (const task of ["Sleep 301 seconds in background", "Sleep 300 seconds in background"]) {
      await window
        .getByRole("button", { name: text("session.backgroundTasks.stopTask", { task }) })
        .click();
    }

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

const todoListTasks = "todo-list-tasks";

const todoListWhole = "todo-list-whole";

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

const backgroundSubagentAsking = "background-subagent-request";

const backgroundSubagentStopped = "background-subagent-request-stopped";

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

const subagentStoppedWithItsCommand = "subagent-stopped-with-its-command";

const subagentsCommandStopped = "subagents-background-command-stopped";

const taskCardIn = (all: (selector: string) => ReadonlyArray<Element>, title: string) =>
  all("[data-kind=BackgroundTask]").find(
    (row) => row.querySelector("button .truncate")?.textContent === title,
  );

const rowsOnTheCard = (all: (selector: string) => ReadonlyArray<Element>, title: string) =>
  [...(taskCardIn(all, title)?.querySelectorAll("[data-kind]") ?? [])].map((row) => [
    row.getAttribute("data-kind"),
    row.querySelector("button .truncate, .font-medium")?.textContent,
    row.getAttribute("data-state"),
  ]);

describe("a command a subagent left running in the background", () => {
  it("has a row of its own in the list, beside the subagent's and the main agent's, and its card stands inside the subagent's card, in the place of its tool call", async () => {
    const { all, playUntil, window } = await sessionInWindow({
      recording: subagentStoppedWithItsCommand,
    });
    const [message = ""] = await commands.recordedMessages(subagentStoppedWithItsCommand);
    await sendIn(window, message);
    await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 3);
    await expect
      .element(tasksDockLineIn(window))
      .toHaveTextContent(text("session.backgroundTasks.running", { count: "3" }));
    await tasksDockLineIn(window).click();
    const stop = text("session.backgroundTasks.stop");

    await expect
      .poll(() => tasksListedIn(all).map((row) => row.replace(/ \| [\dhms ]+ \| /u, " | time | ")))
      .toEqual([
        `running | Find the flaky tests | ${text("session.task.subagent")} | time | ${stop}`,
        `running | Start the preview server | ${text("session.task.command")} | time | ${stop}`,
        `running | Run the tests in watch mode | ${text("session.task.command")} | time | ${stop}`,
      ]);
    await expect
      .poll(() => taskRowsIn(all).map((row) => row.text?.slice(0, 20)))
      .toEqual(["Find the flaky tests", "Start the preview se"]);

    await turnIn(window)
      .getByRole("button", { name: /^Find the flaky tests/u })
      .click();
    await expect
      .poll(() => rowsOnTheCard(all, "Find the flaky tests"))
      .toEqual([
        ["Thinking", text("session.thought"), null],
        ["BackgroundTask", "Run the tests in watch mode", "running"],
        ["ToolCall", "Bash", "running"],
      ]);
  });

  it("stays listed once the subagent has ended, and Stop on its row stops it: the row goes, and its card on the subagent's says it was stopped; the subagent, which then wakes, is listed until it ends", async () => {
    const { all, playUntil, window } = await sessionInWindow({
      recording: subagentsCommandStopped,
    });
    const [message = ""] = await commands.recordedMessages(subagentsCommandStopped);
    await sendIn(window, message);
    const ended = await playUntil(turnEnded);
    expect(openTasksIn(ended)).toHaveLength(1);
    await expect.element(tasksDockLineIn(window)).toHaveTextContent("Watch the build");
    await expect
      .poll(() => taskCardIn(all, "Check the folder")?.getAttribute("data-state"))
      .toBe("completed");
    await turnIn(window)
      .getByRole("button", { name: /^Check the folder/u })
      .click();
    await expect
      .poll(() => rowsOnTheCard(all, "Check the folder"))
      .toEqual([["BackgroundTask", "Watch the build", "running"]]);

    await tasksDockLineIn(window).click();
    await window
      .getByRole("button", {
        name: text("session.backgroundTasks.stopTask", { task: "Watch the build" }),
      })
      .click();
    const woken = await playUntil((saved) =>
      openTasksIn(saved).some(({ id }) => id === backgroundTaskIn(saved)?.id),
    );

    expect(openTasksIn(woken)).toHaveLength(1);
    expect(allTurnsEnded(woken)).toBe(true);
    await expect
      .poll(() => tasksListedIn(all).map((row) => row.split(" | ").slice(0, 2)))
      .toEqual([["running", "Check the folder"]]);
    await expect
      .poll(() => rowsOnTheCard(all, "Check the folder")[0])
      .toEqual(["BackgroundTask", "Watch the build", "interrupted"]);
    await expect
      .poll(() => taskCardIn(all, "Watch the build")?.textContent)
      .toMatch(new RegExp(`${text("session.task.stopped")}$`, "u"));

    await playUntil((saved) => openTasksIn(saved).length === 0);
    await expect.poll(() => tasksDockIn(window).query()).toBeNull();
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
