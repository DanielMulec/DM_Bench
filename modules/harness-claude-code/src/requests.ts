import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { takesKindOf } from "@dm-bench/core/shapes";
import type { QuestionAnswer, RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";

import type { AskedRequest, Translation } from "./translation.ts";

const denialMessage = (words: string | null): string =>
  words === null
    ? "The user denied this tool call."
    : `The user denied this tool call and said: ${words}`;

const keepPlanningMessage = (words: string | null): string =>
  words === null
    ? "The user wants you to keep planning and not carry out this plan yet."
    : `The user wants you to keep planning and not carry out this plan yet, and said: ${words}`;

const withdrawnMessage = "The request was withdrawn before the user answered.";

/**
 * The Harness Requests of a Turn that wait for the user's answer, by the id of their Session
 * Item, each with the answers it offers. A request whose wait Claude Code gave up takes no
 * answer, and after the user's stop or the Turn's end none does.
 */
export class WaitingRequests {
  readonly #waiting = new Map<
    SessionItemId,
    {
      readonly offers: (answer: RequestAnswer) => boolean;
      readonly settle: (answer: RequestAnswer | null) => void;
    }
  >();
  readonly #ended = Promise.withResolvers<void>();
  #answerable = true;
  #over = false;

  /**
   * The user's answer, one the request offers, or null when Claude Code no longer waits for one.
   * A second wait under the same id gives up the first.
   */
  wait(
    id: SessionItemId,
    offers: (answer: RequestAnswer) => boolean,
    signal: AbortSignal,
  ): Promise<RequestAnswer | null> {
    const { promise, resolve } = Promise.withResolvers<RequestAnswer | null>();
    this.#waiting.get(id)?.settle(null);
    const settle = (answer: RequestAnswer | null) => {
      if (this.#waiting.get(id)?.settle === settle) {
        this.#waiting.delete(id);
      }
      signal.removeEventListener("abort", onAbort);
      resolve(answer);
    };
    const onAbort = () => settle(null);
    if (signal.aborted || this.#over) {
      settle(null);
      return promise;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    this.#waiting.set(id, { offers, settle });
    return promise;
  }

  /**
   * Whether `ready` came before Claude Code gave up its ask and before the Turn ended; true
   * or false, it waits no longer than either.
   */
  async until(ready: Promise<void>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.#over) {
      return false;
    }
    const { promise: aborted, resolve: abort } = Promise.withResolvers<boolean>();
    const onAbort = () => abort(false);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([
        ready.then(() => !signal.aborted && !this.#over),
        aborted,
        this.#ended.promise.then(() => false),
      ]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Whether the request waits and takes the answer, which it offers. */
  takes(id: SessionItemId, answer: RequestAnswer): boolean {
    return this.#answerable && this.#waiting.get(id)?.offers(answer) === true;
  }

  /** Hands the user's answer to the request; an answer it does not take is passed over. */
  answer(id: SessionItemId, answer: RequestAnswer): void {
    if (this.takes(id, answer)) {
      this.#waiting.get(id)?.settle(answer);
    }
  }

  /** Takes no answer from now on, as when the user stopped the Turn. */
  stopAnswering(): void {
    this.#answerable = false;
  }

  /** Ends every wait, as the Turn ends. */
  abandonAll(): void {
    this.#over = true;
    this.#answerable = false;
    this.#ended.resolve();
    for (const { settle } of this.#waiting.values()) {
      settle(null);
    }
  }
}

const withdrawnResult: PermissionResult = { behavior: "deny", message: withdrawnMessage };

const questionAnswerText = (answer: QuestionAnswer): string =>
  answer._tag === "OwnAnswer" ? answer.text : answer.labels.join(", ");

const resultOf = (
  request: AskedRequest,
  input: Parameters<CanUseTool>[1],
  answer: RequestAnswer,
): PermissionResult => {
  switch (answer._tag) {
    case "Allow":
    case "Approve":
      return { behavior: "allow" };
    case "Deny":
      return { behavior: "deny", message: denialMessage(answer.words) };
    case "KeepPlanning":
      return { behavior: "deny", message: keepPlanningMessage(answer.words) };
    case "QuestionAnswers": {
      const questions = request._tag === "Question" ? request.questions : [];
      const answers = Object.fromEntries(
        questions.flatMap((question, index) => {
          const given = answer.answers[index];
          return given === undefined ? [] : [[question.text, questionAnswerText(given)] as const];
        }),
      );
      return { behavior: "allow", updatedInput: { ...input, answers } };
    }
  }
};

/**
 * The one place that answers what Claude Code asks about: each ask about a tool is a Harness
 * Request that waits for the user's answer, reported as it opens and as it closes. It opens
 * once Claude Code's message with the tool call has been read, which tells the request's
 * Harness Conversation and subagent. An Allow runs the tool with the input Claude Code gave, and
 * an approved plan too, once Claude Code was set to the Session's Permission Mode; the answers
 * to a question go back with the question's own input, under the text of each question.
 */
export const answerRequests =
  (
    translation: Translation,
    waiting: WaitingRequests,
    report: (report: HarnessReport) => void,
  ): CanUseTool =>
  async (tool, input, { blockedPath, decisionReason, requestId, signal, title, toolUseID }) => {
    if (!(await waiting.until(translation.toolCallRead(toolUseID), signal))) {
      return withdrawnResult;
    }
    const opened = translation.requestOpened({
      tool,
      input,
      toolUseID,
      requestId,
      title,
      decisionReason,
      blockedPath,
    });
    report(opened.item);
    const answer = await waiting.wait(
      opened.item.id,
      (given) => takesKindOf(opened.request, given),
      signal,
    );
    const closed = translation.requestClosed(toolUseID, answer);
    if (closed !== undefined) {
      report(closed);
    }
    return answer === null ? withdrawnResult : resultOf(opened.request, input, answer);
  };
