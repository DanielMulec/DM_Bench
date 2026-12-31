import type {
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import { takesKindOf } from "@dm-bench/core/shapes";
import type { QuestionAnswer, RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";

import { rulesForTheSession, standingRulesOf } from "./standing-rules.ts";
import type { AskedRequest, Translation } from "./translation.ts";

const denied = "The user pressed Deny, so this tool call did not run.";

const denialMessage = (words: string | null): string =>
  words === null ? denied : `${denied} Their words: ${words}`;

const keepPlanningMessage = (words: string | null): string =>
  words === null
    ? "The user wants you to keep planning and not carry out this plan yet."
    : `The user wants you to keep planning and not carry out this plan yet, and said: ${words}`;

const withdrawnMessage = "The request was withdrawn before the user answered.";

/**
 * The Harness Requests of a stream that wait for the user's answer, by their Session Item's id.
 * None takes an answer once Claude Code gave up its wait, the Turn was stopped or the stream ended;
 * an answer the Core took before the stop may still be on its way (#95).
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
  #over = false;
  #stopped = false;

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
    if (!this.waits(signal)) {
      settle(null);
      return promise;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    this.#waiting.set(id, { offers, settle });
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
    return !this.#stopped && this.#waiting.get(id)?.offers(answer) === true;
  }

  /** Hands the user's answer to the request, once it takes it; whether it did. */
  answer(id: SessionItemId, answer: RequestAnswer): boolean {
    const takes = this.takes(id, answer);
    if (takes) {
      this.#waiting.get(id)?.settle(answer);
    }
    return takes;
  }

  /** Takes no answer from now on, as once the Turn was stopped, with which its stream ends. */
  stopAnswering(): void {
    this.#stopped = true;
  }

  /** Ends every wait, as the Turn ends. */
  abandonAll(): void {
    this.#over = true;
    this.#ended.resolve();
    for (const { settle } of this.#waiting.values()) {
      settle(null);
    }
  }
}

const withdrawnResult: PermissionResult = { behavior: "deny", message: withdrawnMessage };

const questionAnswerText = (answer: QuestionAnswer): string =>
  answer._tag === "OwnAnswer" ? answer.text : answer.labels.join(", ");

interface AnsweredAsk {
  readonly tool: string;
  readonly input: Parameters<CanUseTool>[1];
  readonly toolUseID: string;
  readonly standingRules: ReadonlyArray<PermissionUpdate>;
}

const resultOf = (
  request: AskedRequest,
  ask: AnsweredAsk,
  answer: RequestAnswer,
): PermissionResult => {
  const { input } = ask;
  switch (answer._tag) {
    case "Allow":
    case "Approve":
      return { behavior: "allow" };
    case "AllowForSession":
      return {
        behavior: "allow",
        updatedInput: input,
        updatedPermissions: rulesForTheSession(ask.tool, ask.standingRules),
        toolUseID: ask.toolUseID,
      };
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
 * The one place that answers what Claude Code asks about a tool, as a Harness Request; an ask
 * given up, or overtaken by the Turn's end, before its request opened is never reported. An Allow
 * runs the tool on Claude Code's input; a question's answers go back under each question's text.
 */
export const answerRequests =
  (
    translation: Pick<Translation, "toolCallRead" | "requestOpened" | "requestClosed">,
    waiting: WaitingRequests,
    report: (report: HarnessReport) => void,
  ): CanUseTool =>
  async (
    tool,
    input,
    {
      blockedPath,
      decisionReason,
      requestId,
      signal,
      suggestions,
      suppressAlwaysAllowRule,
      title,
      toolUseID,
    },
  ) => {
    await waiting.until(translation.toolCallRead(toolUseID), signal);
    if (!waiting.waits(signal)) {
      return withdrawnResult;
    }
    const standingRules = standingRulesOf(suggestions, suppressAlwaysAllowRule);
    const opened = translation.requestOpened({
      tool,
      input,
      toolUseID,
      requestId,
      title,
      decisionReason,
      blockedPath,
      standingRuleAllowed: standingRules !== null,
    });
    const waited = waiting.wait(
      opened.item.id,
      (given) => takesKindOf(opened.request, given),
      signal,
    );
    report(opened.item);
    const answer = await waited;
    const closed = translation.requestClosed(toolUseID, answer);
    if (closed !== undefined) {
      report(closed);
    }
    return answer === null
      ? withdrawnResult
      : resultOf(
          opened.request,
          { tool, input, toolUseID, standingRules: standingRules ?? [] },
          answer,
        );
  };
