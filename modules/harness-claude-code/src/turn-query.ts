/**
 * Claude Code's Turn as the Agent SDK runs it: its query, the messages it delivers translated
 * into the reports of the Harness Contract, with the reports of the Turn's Harness Requests
 * beside them, and a query started again in a new conversation when Claude Code refuses to
 * resume the conversation at the place DM Bench kept.
 */
import type { CanUseTool, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport, TurnStart } from "@dm-bench/core/host";
import { HarnessMissing } from "@dm-bench/core/shapes";
import { Deferred, Effect, Option, Stream } from "effect";

import type { AgentQuery, AgentSdk, AgentSdkFailed, ClaudeMissing } from "./agent-sdk.ts";
import { modeOptions } from "./modes.ts";
import { optionsAnswerOf, pickedOptions } from "./options.ts";
import { refusesPlace } from "./resume-position.ts";
import type { Translation } from "./translation.ts";

const failedTurn = (message: string): Stream.Stream<HarnessReport> =>
  Stream.make({ _tag: "TurnEnded", reason: "failed", message, stopReason: null, usage: null });

// A Turn that could not start: Claude Code is missing, which the Harness Adapter found out
// itself, so the Turn's end holds no words of Claude Code's and the diagnosis goes to the
// log; or Claude Code failed to start, in its own words.
const notStarted = (error: AgentSdkFailed | ClaudeMissing): Stream.Stream<HarnessReport> =>
  error._tag === "AgentSdkFailed"
    ? failedTurn(error.message)
    : Stream.fromEffect(
        Effect.as(Effect.logWarning("No `claude` is on the PATH.", { searched: error.searched }), {
          _tag: "TurnEnded",
          reason: "failed",
          message: null,
          stopReason: new HarnessMissing({}),
          usage: null,
        } satisfies HarnessReport),
      );

// The Turn's own start-up answer, which replaces what the Host kept, reported once, before the
// reports of the first message Claude Code delivers after it, and so before the Turn's end. A
// Turn whose Claude Code gives none, as one that does not start, leaves the kept one as it is.
const withStartUp = (running: AgentQuery) => {
  let told = false;
  return (reports: ReadonlyArray<HarnessReport>): Stream.Stream<HarnessReport> =>
    Stream.unwrap(
      Effect.map(running.startUpAnswer, (answer) => {
        if (told || Option.isNone(answer)) {
          return Stream.fromIterable(reports);
        }
        told = true;
        const answered: HarnessReport = {
          _tag: "OptionsAnswered",
          answer: optionsAnswerOf(answer.value),
        };
        return Stream.fromIterable([answered, ...reports]);
      }),
    );
};

/** The end of a Turn the user stopped, when Claude Code gives no result after the stop. */
export const interruptedTurn: HarnessReport = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
  usage: null,
};

// A Turn on a Harness Conversation that Claude Code already has resumes it where DM Bench saw
// it last, so that what came after, such as a cut answer, is left behind. A Turn that starts
// one gives it the Session's title, so that Claude Code makes no title of its own.
const conversationOptions = (start: TurnStart) =>
  start.resume === null
    ? start.title === null
      ? null
      : { title: start.title }
    : {
        resume: start.resume.conversationId,
        ...(start.resume.resumeAt === null ? null : { resumeSessionAt: start.resume.resumeAt }),
      };

/** What a Turn of Claude Code is run with beside its start. */
export interface TurnControls {
  /** Answers Claude Code's asks about a tool. */
  readonly canUseTool: CanUseTool;
  /** The reports of the Turn's Harness Requests, as they open and close. */
  readonly requests: Stream.Stream<HarnessReport>;
  /** The user's stop. */
  readonly stop: Deferred.Deferred<void>;
  /** Claude Code's query, once it has started its session. */
  readonly started: Deferred.Deferred<AgentQuery>;
}

// One query of Claude Code in the Turn, on the conversation the options name: its messages,
// translated, up to Claude Code's refusal to resume the conversation at the place the options
// name, which `refused` is told and which ends the query without a Turn's end. A stop
// interrupts it, so that Claude Code keeps in its conversation that the user stopped it, and
// the result that follows ends the Turn as interrupted. The query counts as started once
// Claude Code has started its session, so that a query it refused to start is none.
const claudeCodeQuery = (
  sdk: AgentSdk,
  start: TurnStart,
  read: () => AsyncIterable<SDKUserMessage>,
  translation: Translation,
  { canUseTool, started, stop }: TurnControls,
  conversation: ReturnType<typeof conversationOptions>,
  refused: () => void,
): Stream.Stream<HarnessReport> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const running = yield* sdk.query({
        prompt: read(),
        options: {
          cwd: start.workingFolder,
          ...conversation,
          ...modeOptions(start),
          ...pickedOptions(start.picks),
          canUseTool,
          includePartialMessages: true,
          // A subagent's text and thinking too, not only its tool calls.
          forwardSubagentText: true,
          // Claude Code sends the user's message back under the id it was handed in under; and
          // it streams its thinking summarized, where under the Agent SDK it streams none of
          // the text by default. Only the display is passed: the Agent SDK's `thinking` option
          // with a display would also pass `--thinking=adaptive` and so turn thinking on over
          // the user's own setting of it.
          extraArgs: { "replay-user-messages": null, "thinking-display": "summarized" },
        },
      });
      yield* Deferred.await(stop).pipe(
        Effect.andThen(running.interrupt),
        Effect.catch((error) =>
          Effect.logWarning("Claude Code could not be interrupted.", error.message),
        ),
        Effect.forkScoped,
      );
      const startedUp = withStartUp(running);
      const place =
        conversation !== null && "resumeSessionAt" in conversation
          ? conversation.resumeSessionAt
          : undefined;
      let begun = false;
      return running.messages.pipe(
        Stream.takeWhile((message) => {
          begun ||= message.type === "system" && message.subtype === "init";
          const refusing = !begun && refusesPlace(message, place);
          if (refusing) {
            refused();
          }
          return !refusing;
        }),
        Stream.tap((message) =>
          message.type === "system" && message.subtype === "init"
            ? Deferred.succeed(started, running)
            : Effect.void,
        ),
        Stream.flatMap((message) => startedUp(translation.read(message))),
        Stream.catch((error) =>
          translation.isStopped
            ? Stream.fromEffectDrain(
                Effect.logWarning("Claude Code failed after the user stopped it.", error.message),
              )
            : failedTurn(error.message),
        ),
      );
    }),
  ).pipe(Stream.catch(notStarted));

// Claude Code's Turn: its query, translated, with the reports of its Harness Requests beside
// it. When Claude Code refuses to resume the conversation at the place DM Bench kept, as one
// it never wrote to its file, it took none of the Turn's messages, and the Turn goes on in a
// new conversation, so that the Session is never stuck on that place; what came before is
// then left behind with the old one. Messages that end without a result after a stop end the
// Turn as interrupted.
export const claudeCodeTurn = (
  sdk: AgentSdk,
  start: TurnStart,
  read: () => AsyncIterable<SDKUserMessage>,
  translation: Translation,
  controls: TurnControls,
): Stream.Stream<HarnessReport> => {
  let refused = false;
  const query = (conversation: ReturnType<typeof conversationOptions>) =>
    claudeCodeQuery(sdk, start, read, translation, controls, conversation, () => {
      refused = true;
    });
  const afresh = Stream.fromEffectDrain(
    Effect.andThen(
      Effect.logWarning(
        "Claude Code refused to resume its conversation at the place DM Bench kept; the Turn goes on in a new conversation.",
        { conversation: start.resume?.conversationId, place: start.resume?.resumeAt },
      ),
      Effect.sync(() => translation.startsAfresh()),
    ),
  ).pipe(Stream.concat(query(conversationOptions({ ...start, resume: null }))));
  return query(conversationOptions(start)).pipe(
    Stream.concat(
      Stream.suspend(() => (refused && !translation.isStopped ? afresh : Stream.empty)),
    ),
    Stream.merge(controls.requests, { haltStrategy: "left" }),
    Stream.concat(
      Stream.suspend(() => (translation.isStopped ? Stream.make(interruptedTurn) : Stream.empty)),
    ),
  );
};
