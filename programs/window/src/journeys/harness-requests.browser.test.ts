import type { SessionItem } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import { savedSession } from "../../test-support/asking-the-host.ts";
import { permissionAllowed, subagentRequests } from "../../test-support/recordings.ts";
import { restartedHost } from "../../test-support/restarted-host.ts";
import {
  requestWaiting,
  requestsIn,
  toolCallIn,
  turnEnded,
  userMessagesIn,
  workedLineFor,
} from "../../test-support/saved-sessions.ts";
import { sessionInWindow } from "../../test-support/sessions-in-window.ts";
import { startHost } from "../../test-support/stand-in-shell.ts";
import {
  bubbleOf,
  buttonIn,
  fromTheEndOf,
  messageBoxIn,
  planSwitchIn,
  regionIn,
  requestCardIn,
  scrollListTo,
  scrollRangeOf,
  sendIn,
  stopButtonIn,
} from "../../test-support/window-page.ts";

const permissionDenied = "permission-denied";

const permissionStopped = "permission-stopped";

const permissionAllowedForSession = "permission-allowed-for-session";

const permissionNoStandingRule = "permission-no-standing-rule";

const answersAndKindsIn = ({ items }: { readonly items: ReadonlyArray<SessionItem> }) =>
  items.map(({ content }) => (content._tag === "AnswerText" ? content.text : content._tag));

/** The answers on a request's card, Stop aside, as they stand from left to right. */
const answersOn = (card: Locator) =>
  card
    .getByRole("button")
    .elements()
    .map((button) => button.textContent)
    .filter((name) => name !== text("session.stop"));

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
    await expect.element(messageBoxIn(window)).not.toBeInTheDocument();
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
    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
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
    await expect
      .element(
        requestCardIn(window).getByText(
          text("session.request.position", { position: "1", count: "2" }),
        ),
      )
      .not.toBeInTheDocument();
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
    await expect.element(messageBoxIn(window)).not.toBeInTheDocument();
    await expect.element(numbered("1")).toBeVisible();
    await expect.element(questionIn("Which drink would you like?")).toBeVisible();
    await expect.element(card.getByText("A cup of tea")).toBeVisible();
    await expect.element(questionIn("Which snacks would you like?")).not.toBeInTheDocument();
    await expect.element(buttonIn(window, "session.request.previous")).not.toBeInTheDocument();
    await expect.element(buttonIn(window, "session.request.sendAnswers")).not.toBeInTheDocument();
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
    await expect.element(card).not.toMatchTextContent("## Steps");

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
