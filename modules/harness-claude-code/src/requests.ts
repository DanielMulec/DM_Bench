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
 * The Harness Requests of a stream that wait for the user's answer, by the id of their Session
 * Item. A request whose wait Claude Code gave up takes no answer, after the user's stop none
 * does until a next Turn starts, apart from one of a subagent in the background, which the stop
 * of the Turn leaves running, and after the stream's end none does.
 */
export class WaitingRequests {
  readonly #waiting = new Map<
    SessionItemId,
    {
      readonly offers: (answer: RequestAnswer) => boolean;
      readonly settle: (answer: RequestAnswer | null) => void;
      readonly inBackground: () => boolean;
    }
  >();
  readonly #ended = Promise.withResolvers<void>();
  #answerable = true;
  #over = false;

  /**
   * The user's answer, one the request offers, or null when Claude Code no longer waits for one;
   * `inBackground` tells whether a subagent in the background asked, as it stands when an answer
   * comes. A second wait under the same id gives up the first.
   */
  wait(
    id: SessionItemId,
    offers: (answer: RequestAnswer) => boolean,
    signal: AbortSignal,
    inBackground: () => boolean = () => false,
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
    if (!this.waits(signal)) {
      settle(null);
      return promise;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    this.#waiting.set(id, { offers, settle, inBackground });
    return promise;
  }

  /**
   * Whether a request asked under `signal` still waits: Claude Code did not give it up and the
   * Turn has not ended.
   */
  waits(signal: AbortSignal): boolean {
    return !signal.aborted && !this.#over;
  }

  /** Settles once `ready` came, Claude Code gave up its ask or the Turn ended, whichever first. */
  async until(ready: Promise<void>, signal: AbortSignal): Promise<void> {
    if (!this.waits(signal)) {
      return;
    }
    const { promise: aborted, resolve: abort } = Promise.withResolvers<void>();
    const onAbort = () => abort();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([ready, aborted, this.#ended.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Whether the request waits and takes the answer, which it offers. */
  takes(id: SessionItemId, answer: RequestAnswer): boolean {
    const waiting = this.#waiting.get(id);
    return (
      (this.#answerable || (waiting?.inBackground() === true && !this.#over)) &&
      waiting?.offers(answer) === true
    );
  }

  /** Hands the user's answer to the request; an answer it does not take is passed over. */
  answer(id: SessionItemId, answer: RequestAnswer): void {
    if (this.takes(id, answer)) {
      this.#waiting.get(id)?.settle(answer);
    }
  }

  /**
   * Takes no answer from now on, apart from one of a subagent in the background, as when the
   * user stopped the Turn.
   */
  stopAnswering(): void {
    this.#answerable = false;
  }

  /** Takes answers again, as a next Turn starts on the stream, unless the stream has ended. */
  answerAgain(): void {
    this.#answerable = !this.#over;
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
 * Request that waits for the user's answer, reported as it opens and as it closes. An ask that
 * Claude Code gave up, or that the Turn's end overtook, before its request opened is withdrawn
 * and never reported. An Allow and an approved plan run the tool with the input Claude Code
 * gave; the answers to a question go back with the question's own input, under the text of
 * each question.
 */
export const answerRequests =
  (
    translation: Pick<
      Translation,
      "toolCallRead" | "requestOpened" | "requestClosed" | "inBackground"
    >,
    waiting: WaitingRequests,
    report: (report: HarnessReport) => void,
  ): CanUseTool =>
  async (tool, input, { blockedPath, decisionReason, requestId, signal, title, toolUseID }) => {
    await waiting.until(translation.toolCallRead(toolUseID), signal);
    if (!waiting.waits(signal)) {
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
    const waited = waiting.wait(
      opened.item.id,
      (given) => takesKindOf(opened.request, given),
      signal,
      () => translation.inBackground(opened.item.subagent),
    );
    report(opened.item);
    const answer = await waited;
    const closed = translation.requestClosed(toolUseID, answer);
    if (closed !== undefined) {
      report(closed);
    }
    return answer === null ? withdrawnResult : resultOf(opened.request, input, answer);
  };
