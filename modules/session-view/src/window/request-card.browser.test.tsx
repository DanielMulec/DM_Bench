/**
 * The cards of a Harness Request as they are drawn, in real Chromium: a permission's change to
 * a file as the lines of that change in their colours, what else a tool would run in a block
 * of code, under what it was asked, once, and questions one at a time, with Previous, Next,
 * and Send once every question has an answer.
 */
import {
  AskedQuestion,
  ChangedLine,
  ChangeHunk,
  FileChange,
  HarnessRequest,
  OwnAnswer,
  Permission,
  PickedOptions,
  Question,
  QuestionAnswers,
  QuestionOption,
  SessionItem,
  SessionItemId,
  TurnId,
} from "@dm-bench/core/shapes";
import type { RequestAnswer } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { RequestCard } from "./request-card.tsx";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

// A permission about the tool call, asking `asked`, with its detail and its change to a file.
const permissionOf = (
  tool: string,
  asked: string,
  detail: string | null,
  change: FileChange | null = null,
) =>
  new Permission({
    tool,
    asked,
    detail,
    change,
    toolCall: SessionItemId.make("a-tool-call"),
    sentence: null,
    reason: null,
    blockedPath: null,
    answer: null,
  });

const draw = (request: HarnessRequest["request"], onAnswer = (_: RequestAnswer) => {}) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(
    <RequestCard
      item={
        new SessionItem({
          id: SessionItemId.make("a-request"),
          rawId: null,
          turnId: TurnId.make("a-turn"),
          closing: null,
          position: 1,
          subagent: null,
          content: new HarnessRequest({ request }),
        })
      }
      request={request}
      subagentTask={null}
      waiting={1}
      busy={false}
      onAnswer={onAnswer}
      onStop={() => {}}
    />,
  );
  return container;
};

// What the card shows of what the tool was asked: the line above the block, and the block.
const previewOf = (container: HTMLElement) => {
  const block = container.querySelector("pre");
  return {
    asked: block?.previousElementSibling?.textContent ?? null,
    block: block?.textContent ?? null,
  };
};

const line = (sign: ChangedLine["sign"], lineText: string) =>
  new ChangedLine({ sign, text: lineText });

// The lines of a drawn change: each line's number, sign and text, and the colour of its tint,
// by its class, since a component test loads no style sheet.
const diffLinesOf = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-slot=diff-line]")].map((row) => ({
    cells: [...row.children].map((cell) => cell.textContent),
    tint: ["added", "removed"].find((colour) => row.classList.contains(`bg-${colour}/13`)) ?? null,
  }));

describe("a permission's card", () => {
  it("shows an edit's change as its lines, numbered, signed and tinted, under the file's path and counts", async () => {
    const change = new FileChange({
      path: "/work/app.py",
      hunks: [
        new ChangeHunk({
          oldStart: 12,
          newStart: 12,
          lines: [line(" ", "def main():"), line("-", "    return 1"), line("+", "    return 2")],
        }),
      ],
      added: 1,
      removed: 1,
      cut: false,
      everyOccurrence: false,
    });
    const container = draw(permissionOf("Edit", "/work/app.py", null, change));

    await expect.poll(() => diffLinesOf(container).length).toBe(3);
    expect(diffLinesOf(container)).toEqual([
      { cells: ["12", " ", "def main():"], tint: null },
      { cells: ["13", "−", "    return 1"], tint: "removed" },
      { cells: ["13", "+", "    return 2"], tint: "added" },
    ]);
    const head = container.querySelector("[data-slot=file-diff] > div");
    expect(head?.textContent).toBe("/work/app.py+1−1");
    // The Python code is coloured by its language.
    const keyword = [
      ...container.querySelectorAll<HTMLElement>("[data-slot=diff-line] span span"),
    ].find((token) => token.textContent === "def");
    expect(keyword?.style.color).not.toBe("");
    expect(container.textContent).not.toContain(text("session.diff.everyOccurrence"));
  });

  it("shows a file write's content as added lines from the first, its first ten until the rest is opened", async () => {
    const lines = Array.from({ length: 20 }, (_, at) => line("+", `line ${at + 1}`));
    const change = new FileChange({
      path: "/work/notes.txt",
      hunks: [new ChangeHunk({ oldStart: 0, newStart: 1, lines })],
      added: 20,
      removed: 0,
      cut: false,
      everyOccurrence: false,
    });
    const container = draw(permissionOf("Write", "/work/notes.txt", null, change));

    await expect.poll(() => diffLinesOf(container).length).toBe(10);
    expect(diffLinesOf(container)[0]).toEqual({ cells: ["1", "+", "line 1"], tint: "added" });
    await userEvent.click(
      page.getByRole("button", { name: text("session.diff.showAll", { lines: "20" }) }),
    );
    await expect.poll(() => diffLinesOf(container).length).toBe(20);
  });

  it("shows an edit at no known place without numbers, counts the whole change when cut, and says when it replaces every occurrence", async () => {
    const change = new FileChange({
      path: "/work/a.txt",
      hunks: [
        new ChangeHunk({
          oldStart: null,
          newStart: null,
          lines: [line("-", "x"), line("+", "y")],
        }),
      ],
      added: 3,
      removed: 4,
      cut: true,
      everyOccurrence: true,
    });
    const container = draw(permissionOf("Edit", "/work/a.txt", null, change));

    await expect
      .poll(() => diffLinesOf(container).map(({ cells }) => cells))
      .toEqual([
        ["−", "x"],
        ["+", "y"],
      ]);
    expect(container.querySelector("[data-slot=diff-gap]")).not.toBeNull();
    expect(container.querySelector("[data-slot=line-counts]")?.textContent).toBe("+3−4");
    expect(container.textContent).toContain(text("session.diff.everyOccurrence"));
  });

  it("shows what a write saved before changes had would put in the file in the block, under the file's path", async () => {
    const container = draw(permissionOf("Write", "/work/notes.txt", "first line\nsecond line"));

    await expect.poll(() => previewOf(container).block).toBe("first line\nsecond line");
    expect(previewOf(container).asked).toBe("/work/notes.txt");
  });

  it("shows a command that its detail repeats once, in the block", async () => {
    const container = draw(permissionOf("Bash", "git status", "git status"));

    await expect.poll(() => previewOf(container).block).toBe("git status");
    expect(previewOf(container).asked).toBeNull();
    expect(container.querySelector("[data-slot=diff]")).toBeNull();
  });

  it("shows what was asked in the block when the permission has no detail", async () => {
    const container = draw(permissionOf("WebFetch", "https://example.com", null));

    await expect.poll(() => previewOf(container).block).toBe("https://example.com");
    expect(previewOf(container).asked).toBeNull();
  });
});

const askedOf = (questionText: string, labels: ReadonlyArray<string>, multiSelect = false) =>
  new AskedQuestion({
    text: questionText,
    header: questionText.split(" ")[0] ?? "",
    options: labels.map((label) => new QuestionOption({ label, description: `About ${label}` })),
    multiSelect,
  });

const questionOf = (questions: ReadonlyArray<AskedQuestion>) =>
  new Question({ questions, toolCall: SessionItemId.make("a-tool-call"), answer: null });

const button = (name: string) => page.getByRole("button", { name, exact: true });

// Which of two questions the card shows.
const numbered = (number: string) => text("session.request.questionNumber", { number, count: "2" });

const ownAnswer = (question: string) =>
  page.getByRole("textbox", { name: text("session.request.ownAnswer", { question }) });

describe("a question request's card", () => {
  it("pages through its questions one at a time, and sends the answers from the last once each has one", async () => {
    const given: Array<RequestAnswer> = [];
    const container = draw(
      questionOf([
        askedOf("Which colour?", ["Red", "Blue"]),
        askedOf("Which sizes?", ["Small", "Large"], true),
      ]),
      (answer) => given.push(answer),
    );
    const marked = () => container.querySelectorAll("[data-slot=choice][data-invalid]").length;

    await expect.element(page.getByText(numbered("1"))).toBeVisible();
    expect(container.textContent).toContain("Which colour?");
    expect(container.textContent).not.toContain("Which sizes?");
    expect(container.textContent).not.toContain(text("session.request.previous"));
    expect(container.textContent).not.toContain(text("session.request.sendAnswers"));
    // Next without an answer stays, and marks the question's options.
    await userEvent.click(button(text("session.request.next")));
    expect(container.textContent).toContain("Which colour?");
    await expect.poll(marked).toBe(2);

    await userEvent.click(page.getByText("Blue", { exact: true }));
    expect(marked()).toBe(0);
    await userEvent.click(button(text("session.request.next")));

    await expect.element(page.getByText(numbered("2"))).toBeVisible();
    expect(container.textContent).not.toContain("Which colour?");
    expect(marked()).toBe(0);
    await userEvent.click(button(text("session.request.sendAnswers")));
    await expect.poll(marked).toBe(2);
    expect(given).toEqual([]);
    await userEvent.click(button(text("session.request.previous")));
    await expect.element(page.getByText(numbered("1"))).toBeVisible();
    // The answer given stays with its question.
    await expect.element(page.getByRole("radio", { name: "Blue" })).toBeChecked();
    await userEvent.click(button(text("session.request.next")));

    await userEvent.fill(
      page.getByRole("textbox", {
        name: text("session.request.ownAnswer", { question: "Which sizes?" }),
      }),
      "Medium",
    );
    await userEvent.click(button(text("session.request.sendAnswers")));

    expect(given).toEqual([
      new QuestionAnswers({
        answers: [new PickedOptions({ labels: ["Blue"] }), new OwnAnswer({ text: "Medium" })],
      }),
    ]);
  });

  it("goes on with Enter in the field of an own answer, and never submits the form around it", async () => {
    const given: Array<RequestAnswer> = [];
    const container = draw(
      questionOf([askedOf("Which colour?", ["Red"]), askedOf("Which size?", ["Small"])]),
      (answer) => given.push(answer),
    );
    let submitted = 0;
    const form = document.createElement("form");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitted++;
    });
    container.replaceWith(form);
    form.append(container);

    await userEvent.fill(ownAnswer("Which colour?"), "Green");
    await userEvent.keyboard("{Enter}");
    await expect.element(ownAnswer("Which size?")).toBeVisible();
    await userEvent.fill(ownAnswer("Which size?"), "Huge");
    await userEvent.keyboard("{Enter}");

    expect(submitted).toBe(0);
    expect(given).toEqual([
      new QuestionAnswers({
        answers: [new OwnAnswer({ text: "Green" }), new OwnAnswer({ text: "Huge" })],
      }),
    ]);
  });

  it("shows a single question without its number, with Send at once", async () => {
    const given: Array<RequestAnswer> = [];
    const container = draw(questionOf([askedOf("Which colour?", ["Red", "Blue"])]), (answer) =>
      given.push(answer),
    );

    await expect.element(button(text("session.request.sendAnswers"))).toBeVisible();
    expect(container.textContent).not.toContain(
      text("session.request.questionNumber", { number: "1", count: "1" }),
    );
    expect(container.textContent).not.toContain(text("session.request.next"));
    await userEvent.click(page.getByText("Red", { exact: true }));
    await userEvent.click(button(text("session.request.sendAnswers")));

    expect(given).toEqual([
      new QuestionAnswers({ answers: [new PickedOptions({ labels: ["Red"] })] }),
    ]);
  });
});
