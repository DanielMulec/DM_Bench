import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Effect, Option, Stream } from "effect";
import { randomUUID } from "node:crypto";

import { AgentSdkFailed } from "../agent-sdk.ts";
import type { ClaudeMissing, QueryParams } from "../agent-sdk.ts";
import type { AgentSdk } from "../host.ts";
import { isMessage } from "../replay/format.ts";
import type { Played } from "../replay/recorded.ts";
import { commandsNamed, firstResultOf } from "./next-message.ts";

/** What Claude Code notes of a message it was handed, by the message's id. */
export type NoteState = "queued" | "started" | "completed" | "cancelled" | "discarded" | "refused";

const isAbout = (line: Played, id: string) =>
  "out" in line && JSON.stringify(line.out).includes(id);

const isResult = (line: Played) => "out" in line && line.out.type === "result";

const withoutTheTie = (line: Played, id: string): Played => {
  if (!("out" in line) || line.out.type !== "result") {
    return line;
  }
  const { user_message_uuid: one, user_message_uuids: all, ...result } = line.out;
  return {
    ...line,
    out: {
      ...result,
      ...(one === undefined || one === id ? null : { user_message_uuid: one }),
      ...(all === undefined ? null : { user_message_uuids: all.filter((tied) => tied !== id) }),
    },
  };
};

export const noteOf = (id: string, state: NoteState): SDKMessage => {
  const note: unknown = {
    type: "command_lifecycle",
    command_uuid: id,
    state,
    uuid: randomUUID(),
    session_id: "",
  };
  if (!isMessage(note)) {
    throw new Error("A note is no message of the Agent SDK's.");
  }
  return note;
};

export const wordsOfAFailedResult = "The credit is used up.";

/** A result of Claude Code's, failed or not, that names as taken the messages `ties`, or none. */
export const resultThat = (
  ends: "completed" | "failed",
  ties: ReadonlyArray<string> = [],
): SDKMessage => {
  const result = firstResultOf("plain-text-answer");
  if (result.type !== "result" || result.subtype !== "success") {
    throw new Error("The recording holds no such result.");
  }
  const { user_message_uuid: _one, user_message_uuids: _all, ...rest } = result;
  const tied: unknown = {
    ...rest,
    ...(ends === "failed" ? { is_error: true, result: wordsOfAFailedResult } : null),
    ...(ties.length === 0 ? null : { user_message_uuid: ties[0], user_message_uuids: ties }),
  };
  if (!isMessage(tied)) {
    throw new Error("A result is no message of the Agent SDK's.");
  }
  return tied;
};

/**
 * The lines of a query in which Claude Code takes the message handed in `at` that place and never
 * confirms it: of what it said about it, `notes` alone are left, right after it was handed in or
 * after the first result where one comes later.
 */
export const neverConfirming = (
  lines: ReadonlyArray<Played>,
  at: number,
  notes: ReadonlyArray<NoteState> = [],
): ReadonlyArray<Played> => {
  const handedIn = lines.flatMap((line, place) => ("in" in line ? [{ line, place }] : []))[at];
  const id = handedIn?.line.in.uuid;
  if (handedIn === undefined || id === undefined) {
    throw new Error(`The query was handed no message at place ${at}, or one with no id.`);
  }
  const results = lines.flatMap((line, place) =>
    isResult(line) && place > handedIn.place ? [place] : [],
  );
  const firstAnswered = at === 0 ? handedIn.place : (results[0] ?? handedIn.place);
  const kept = lines
    .slice(0, firstAnswered + 1)
    .flatMap((line) => (!isAbout(line, id) || isResult(line) ? [withoutTheTie(line, id)] : []));
  const last = lines[firstAnswered];
  const t = last !== undefined && "t" in last ? last.t : 0;
  return [...kept, ...notes.map((state) => ({ t, out: noteOf(id, state) }))];
};

/** How a stand-in's first query ends before Claude Code read anything of its prompt. */
interface EndsUnread {
  /** Once it is done, the query ends. */
  readonly ends: Deferred.Deferred<void>;
  /** The words it fails with; without them it ends without failing. */
  readonly words?: string;
  /** How many queries, from the first, end so; one unless named. */
  readonly queries?: number;
  /** What it delivers at once, before it ends. */
  readonly says?: ReadonlyArray<SDKMessage>;
}

/** Claude Code whose first queries end without having read a message; the later are `sdk`'s own. */
export const endingUnread = (
  sdk: AgentSdk,
  { ends, queries = 1, says = [], words }: EndsUnread,
) => {
  const started = { queries: 0 };
  const ending: AgentSdk = {
    ...sdk,
    query: (params) => {
      started.queries += 1;
      if (started.queries > queries) {
        return sdk.query(params);
      }
      const end = Stream.concat(
        Stream.fromIterable(says),
        Stream.fromEffectDrain(Deferred.await(ends)),
      );
      return Effect.map(sdk.query(params), (running) => ({
        ...running,
        messages:
          words === undefined
            ? end
            : Stream.concat(end, Stream.fail(new AgentSdkFailed({ message: words }))),
      }));
    },
  };
  return { sdk: ending, started };
};

const readingInto = (read: Array<unknown>, { prompt: messages }: Pick<QueryParams, "prompt">) => {
  const prompt = messages[Symbol.asyncIterator]();
  return Effect.map(
    Effect.promise(() => prompt.next()),
    (next) => {
      if (next.done === true) {
        return Option.none<string>();
      }
      read.push(next.value.message.content);
      return Option.some(next.value.uuid ?? "");
    },
  );
};

const idOrBlank = Option.getOrElse(() => "");

const readingToTheEnd = (readNext: ReturnType<typeof readingInto>) =>
  Stream.fromEffectRepeat(readNext).pipe(Stream.takeWhile(Option.isSome), Stream.drain);

/**
 * Claude Code that reads the first message of its prompt and no more, until `goesOn` or an interrupt:
 * it then delivers what `says` gives for that message, `saidAll` done as the last of it is taken, and
 * reads on, delivering nothing more, or fails with `breaksWith`. `read` holds the texts it read.
 */
export const readingOneMessage = (
  sdk: AgentSdk,
  says: (id: string) => ReadonlyArray<SDKMessage>,
  breaksWith?: string,
) => {
  const goesOn = Deferred.makeUnsafe<void>();
  const saidAll = Deferred.makeUnsafe<void>();
  let said: ReadonlyArray<SDKMessage> = [];
  const read = new Array<unknown>();
  const reading: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => {
        const readNext = readingInto(read, params);
        const saidOfTheFirst = readNext.pipe(
          Effect.tap(() => Deferred.await(goesOn)),
          Effect.map((id) => {
            said = says(idOrBlank(id));
            return said;
          }),
        );
        return {
          ...running,
          messages: Stream.fromIterableEffect(saidOfTheFirst).pipe(
            Stream.rechunk(1),
            Stream.tap((message) =>
              message === said.at(-1) ? Deferred.succeed(saidAll, undefined) : Effect.void,
            ),
            Stream.concat(
              breaksWith === undefined
                ? readingToTheEnd(readNext)
                : Stream.fail(new AgentSdkFailed({ message: breaksWith })),
            ),
          ),
          interrupt: Effect.asVoid(Deferred.succeed(goesOn, undefined)),
        };
      }),
  };
  return {
    sdk: reading,
    read,
    goesOn: Deferred.succeed(goesOn, undefined),
    saidAll: Deferred.await(saidAll),
  };
};

/** Claude Code that completes each message of its prompt. `read` holds the texts it read, of every query. */
export const completingEach = (sdk: AgentSdk) => {
  const read = new Array<unknown>();
  const completing: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        messages: Stream.fromEffectRepeat(readingInto(read, params)).pipe(
          Stream.takeWhile(Option.isSome),
          Stream.map((id) => resultThat("completed", [idOrBlank(id)])),
        ),
      })),
  };
  return { sdk: completing, read };
};

/**
 * Claude Code that completes the first message of its prompt, gives a failed result tied to nothing
 * and lists the command `listed` at `fails`, reads the next message at `readsOn` and then breaks in
 * `words`, or ends without them, with no word of that message. `read` holds the texts it read.
 */
export const endingOnTheNextMessage = (sdk: AgentSdk, listed: string, words?: string) => {
  const [fails, readsOn] = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
  const read = new Array<unknown>();
  const ending: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => {
        const readNext = readingInto(read, params);
        return {
          ...running,
          messages: Stream.fromEffect(
            Effect.map(readNext, (id) => resultThat("completed", [idOrBlank(id)])),
          ).pipe(
            Stream.concat(Stream.fromEffectDrain(Deferred.await(fails))),
            Stream.concat(Stream.make(resultThat("failed"), commandsNamed(listed))),
            Stream.concat(Stream.fromEffectDrain(Deferred.await(readsOn))),
            Stream.concat(Stream.fromEffectDrain(readNext)),
            Stream.concat(
              words === undefined
                ? Stream.empty
                : Stream.fail(new AgentSdkFailed({ message: words })),
            ),
          ),
        };
      }),
  };
  return {
    sdk: ending,
    read,
    fails: Deferred.succeed(fails, undefined),
    readsOn: Deferred.succeed(readsOn, undefined),
  };
};

/**
 * Claude Code that completes the first message of its prompt and begins a Turn of its own with `init`;
 * at `fails` that Turn fails and it begins another, `begunAgain` done once the Harness Adapter asks for
 * more after that one's `init`, and it reads on, delivering nothing more. `read` holds the texts it read.
 */
export const beginningTwoTurnsOfItsOwn = (sdk: AgentSdk, init: SDKMessage) => {
  const [fails, begunAgain] = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
  const read = new Array<unknown>();
  const beginning: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => {
        const readNext = readingInto(read, params);
        const first = Effect.map(readNext, (id) => [
          resultThat("completed", [idOrBlank(id)]),
          init,
        ]);
        return {
          ...running,
          messages: Stream.fromIterableEffect(first).pipe(
            Stream.concat(Stream.fromEffectDrain(Deferred.await(fails))),
            Stream.concat(Stream.make(resultThat("failed"))),
            Stream.concat(Stream.make(init)),
            Stream.concat(Stream.fromEffectDrain(Deferred.succeed(begunAgain, undefined))),
            Stream.concat(readingToTheEnd(readNext)),
          ),
        };
      }),
  };
  return {
    sdk: beginning,
    read,
    fails: Deferred.succeed(fails, undefined),
    begunAgain: Deferred.await(begunAgain),
  };
};

/** An Agent SDK whose first `times` queries are not started, as `failure` says; the later are `sdk`'s. */
export const notStarting = (
  sdk: AgentSdk,
  failure: AgentSdkFailed | ClaudeMissing,
  times: number,
) => {
  const asked = { queries: 0 };
  const failing: AgentSdk = {
    ...sdk,
    query: (params) =>
      Effect.suspend(() => {
        asked.queries += 1;
        return asked.queries <= times ? Effect.fail(failure) : sdk.query(params);
      }),
  };
  return { sdk: failing, asked };
};
