/**
 * The journey of the Host's connection against the real Claude Code, for the live check and
 * for making a recording: a Host on a throwaway Data Folder with the Claude Code Harness
 * Adapter, a Project for an empty scratch folder, a Session whose settings are opened, which
 * asks Claude Code for its start-up answer, set to the Permission Mode, Plan and the picks of
 * Harness Options asked for once that answer arrived, and its messages, each sent once
 * the Turn before has ended and followed until its Turn ends, the first Turn stopped by the
 * user while its answer streams if asked, a message sent into the first Turn while it runs if
 * asked, then that Turn stopped if asked, the Harness Conversation's own file moved away
 * before the second Turn if asked, what is asked done between the first Turn and the second,
 * each Harness Request answered as told, one reply after the other; then, after the title
 * Claude Code makes for the first message if asked, the Host stops, or it is stopped while the
 * last answer streams, or the Session is deleted while the last answer streams and the Host
 * stops after it. It notes every row of the Session the
 * list of Projects and Sessions told. It runs on real time and spends the user's usage.
 */
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import {
  Allow,
  Approve,
  Deny,
  KeepPlanning,
  OwnAnswer,
  PickedOptions,
  QuestionAnswers,
  SessionItemId,
} from "@dm-bench/core/shapes";
import type {
  HarnessRequest,
  OptionPicks,
  PermissionMode,
  RequestAnswer,
  SessionId,
  SessionRow,
  SessionSettings,
  SessionUpdate,
  SettingsOfSession,
  WholeSession,
} from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { Clock, Data, Duration, Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import type { PlatformError } from "effect";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { claudeCodeAdapter, startUpLimit } from "../src/host.ts";
import { projectFolderName } from "../src/scrubbing.ts";
import type { AgentSdk } from "../src/host.ts";

/** The cheapest Model. */
export const cheapestModel = "haiku";

// Claude Code's own folder of plans, which its plan mode writes into without asking.
const plansFolder = join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), "plans");

const plansNow = (): ReadonlySet<string> => {
  try {
    return new Set(readdirSync(plansFolder));
  } catch {
    return new Set();
  }
};

/**
 * Notes the plan files in Claude Code's own folder of plans now; the paths of those that
 * came after, which Claude Code's plan mode wrote meanwhile, once asked.
 */
export const watchPlans = (): (() => ReadonlyArray<string>) => {
  const before = plansNow();
  return () =>
    [...plansNow()].flatMap((file) => (before.has(file) ? [] : [join(plansFolder, file)]));
};

interface ProcessRow {
  readonly pid: string;
  readonly ppid: string;
  readonly command: string;
}

const processes = (): ReadonlyArray<ProcessRow> =>
  execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 10_000 })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match?.[1] === undefined || match[2] === undefined
        ? []
        : [{ pid: match[1], ppid: match[2], command: match[3] ?? "" }];
    });

// The processes below the given ones, the given ones included.
const withDescendants = (rows: ReadonlyArray<ProcessRow>, roots: ReadonlySet<string>) => {
  const below = new Set(roots);
  let grown = true;
  while (grown) {
    grown = false;
    for (const row of rows) {
      if (!below.has(row.pid) && below.has(row.ppid)) {
        below.add(row.pid);
        grown = true;
      }
    }
  }
  return rows.filter((row) => below.has(row.pid));
};

const described = (row: ProcessRow) => `${row.pid} ${row.command}`;

// Whether a process's command runs Claude Code itself.
const isClaudeCommand = (command: string): boolean => /(^|\/)claude(\s|$)/u.test(command);

/**
 * The `claude` processes that descend from this process, with every process they started,
 * as `ps` lists them.
 */
export const claudeProcesses = (): ReadonlyArray<string> => {
  const rows = processes();
  const ours = withDescendants(rows, new Set([String(process.pid)]));
  const claude = ours.filter((row) => isClaudeCommand(row.command));
  return withDescendants(rows, new Set(claude.map((row) => row.pid))).map(described);
};

/** Of the processes given as `claudeProcesses` described them, those that still run. */
export const stillRunning = (seen: ReadonlyArray<string>): ReadonlyArray<string> => {
  const now = new Set(processes().map(described));
  return seen.filter((entry) => now.has(entry));
};

// Claude Code names a conversation by a UUID, which is also the name of its file.
const isUuid = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

/**
 * The first Turn named no Harness Conversation, or none by a UUID, so there is no file of it
 * to move away.
 */
class NoConversationNamed extends Data.TaggedError("NoConversationNamed")<{
  /** The scratch folder the first Turn ran in. */
  readonly workingFolder: string;
}> {}

/**
 * How the journey answers a Harness Request: a permission with an allow or a denial, a plan
 * approval with an approval or by asking to keep planning, a question by picking for each
 * question its first option, or its first two where it allows several, or any request by
 * stopping its Turn.
 */
export type RequestReply = "allow" | "deny" | "approve" | "keepPlanning" | "pick" | "stop";

/**
 * The answer the reply gives to the request, with the words given for a denial or for keeping
 * on planning; for picking, the words answer the last question in place of its options.
 */
const answerFor = (
  reply: Exclude<RequestReply, "stop">,
  request: HarnessRequest["request"],
  words: string | null,
): RequestAnswer => {
  switch (reply) {
    case "allow":
      return new Allow({});
    case "deny":
      return new Deny({ words });
    case "approve":
      return new Approve({});
    case "keepPlanning":
      return new KeepPlanning({ words });
    case "pick": {
      const questions = request._tag === "Question" ? request.questions : [];
      return new QuestionAnswers({
        answers: questions.map((question, index) =>
          words !== null && index === questions.length - 1
            ? new OwnAnswer({ text: words })
            : new PickedOptions({
                labels: question.options
                  .slice(0, question.multiSelect ? 2 : 1)
                  .map((option) => option.label),
              }),
        ),
      });
    }
  }
};

/** What the journey hands what it does between the first Turn and the second. */
export interface BetweenTurns {
  readonly client: HostClient;
  readonly sessionId: SessionId;
  /** The Harness's own id of the first Turn's Harness Conversation, once it reported one. */
  readonly conversationId: string | null;
  /** The scratch folder, the Project's folder. */
  readonly workingFolder: string;
  /**
   * Waits until the list told the Session a second title after the first message's, or the
   * time for it is up; the titles it told so far, each once, in their order.
   */
  readonly awaitTitle: Effect.Effect<ReadonlyArray<string>>;
}

export interface JourneyOptions {
  /** The Permission Mode the Session is set to before its first message; its own when not named. */
  readonly permissionMode?: PermissionMode;
  /** Whether Plan is on in the Session; off when not named. */
  readonly plan?: boolean;
  /**
   * The picks of Harness Options the Session is set to once Claude Code's start-up answer
   * declared them, as Claude Code names their values; each option is on Default when not named.
   */
  readonly picks?: OptionPicks;
  /**
   * Rules of Claude Code's own that ask about a tool, such as `Write`, written into the
   * scratch folder's own settings of Claude Code, as a user's settings would hold them.
   */
  readonly askRules?: ReadonlyArray<string>;
  /**
   * How the Harness Requests are answered once they are open, the first with the first reply,
   * each later one with the next, and the last reply for all the rest; none is answered when
   * none is named.
   */
  readonly replies?: ReadonlyArray<RequestReply>;
  /** The words a denial or keeping on planning gives, or the own answer of picking. */
  readonly words?: string;
  /**
   * How long each Harness Request waits before it is answered, so that requests that come
   * close together wait at once; it is answered as soon as it is open when not named.
   */
  readonly replyAfter?: Duration.Duration;
  /**
   * Stops the first Turn as the user does once its answer streams, and sends the next
   * message once that Turn has ended and its Claude Code processes are gone.
   */
  readonly stopFirstTurn?: boolean;
  /**
   * A message sent into the first Turn while it runs: once a tool call of it runs, or once its
   * answer streams; with `thenStop`, the Turn is stopped as the user does once the message is
   * saved, and the next message is sent once that Turn has ended and its Claude Code
   * processes are gone.
   */
  readonly sendWhileRunning?:
    | {
        readonly text: string;
        readonly when: "toolRuns" | "answerStreams";
        readonly thenStop?: boolean;
      }
    | undefined;
  /**
   * Moves the file in which Claude Code keeps the Harness Conversation of the first Turn out
   * of Claude Code's folders before the second message is sent, as when Claude Code has
   * removed it, so that the next Turns resume a conversation that is gone.
   */
  readonly loseConversation?: boolean;
  /** Done once the first Turn has ended, before the second message is sent. */
  readonly betweenTurns?: (between: BetweenTurns) => Effect.Effect<void>;
  /**
   * What cuts the last Turn once its answer streams, if anything: `stopHost` stops the Host
   * and then starts a Host again on the same Data Folder to read the Session as it holds it;
   * `delete` writes a file of the Project's own into the scratch folder before the first
   * message, deletes the Session, and reads what the Host holds of it before the Host stops.
   */
  readonly cutLastTurn?: "stopHost" | "delete";
  /**
   * Once the last Turn has ended, waits for the title Claude Code makes for the first message
   * before the Host stops: until the list tells the Session a second title after the first
   * message's, or the Host's limit for the title call, with some room, is up.
   */
  readonly awaitTitle?: boolean;
}

export interface JourneyResult {
  /** What the Session's settings told once Claude Code's start-up answer arrived, if it did. */
  readonly declaredAtStart: SettingsOfSession | undefined;
  /** The `claude` processes still running a while after Claude Code's start-up answer arrived. */
  readonly leftAfterStartUp: ReadonlyArray<string>;
  /** Every update the Session's stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<SessionUpdate>;
  /** The ids under which the messages were sent, in their order. */
  readonly messageIds: ReadonlyArray<SessionItemId>;
  /** With `sendWhileRunning`, the id under which the message was sent into the first Turn. */
  readonly sentIntoId: SessionItemId | undefined;
  /** The `claude` processes seen while the answer to the last message streamed. */
  readonly runningDuringTurn: ReadonlyArray<string>;
  /**
   * With `stopFirstTurn` or a stop after `sendWhileRunning`, the `claude` processes seen when
   * the user stopped the first Turn.
   */
  readonly runningWhenStopped: ReadonlyArray<string>;
  /**
   * With `stopFirstTurn` or a stop after `sendWhileRunning`, the processes seen when the user
   * stopped the first Turn that still ran a while after the Turn had ended.
   */
  readonly leftAfterTurnStop: ReadonlyArray<string>;
  /**
   * The processes left after the Host stopped: those seen while the answer streamed that
   * still run, wherever they now hang, and any `claude` process still below this one.
   */
  readonly leftAfterStop: ReadonlyArray<string>;
  /** With `cutLastTurn: "stopHost"`, the Session as the Host started again holds it. */
  readonly afterRestart: WholeSession | undefined;
  /** What the Session was set to once its last Turn had ended; none once it was deleted. */
  readonly settingsAfter: SessionSettings | undefined;
  /** Every row of the Session the list told while the Host ran, in their order. */
  readonly rowsTold: ReadonlyArray<SessionRow>;
  /** The scratch folder Claude Code worked in, by each of its paths. */
  readonly workingFolder: ReadonlyArray<string>;
  /**
   * What the scratch folder, empty at first but for Claude Code's settings that `askRules`
   * wrote, held after the Host stopped.
   */
  readonly inWorkingFolder: ReadonlyArray<string>;
  /** What the scratch folder held as each reply was given, in the order of the replies. */
  readonly inWorkingFolderAtReplies: ReadonlyArray<ReadonlyArray<string>>;
  /** With `cutLastTurn: "delete"`, what was seen of the delete. */
  readonly deleted: DeleteSeen | undefined;
}

/** What the journey saw of a delete while the last answer streamed. */
interface DeleteSeen {
  /** The `claude` processes seen as the delete was asked. */
  readonly runningAtDelete: ReadonlyArray<string>;
  /** Of those, the ones that still ran once the Host answered the delete. */
  readonly leftAtAnswer: ReadonlyArray<string>;
  /**
   * Whether the list, at a subscribe after the delete, still held the Session; undefined when
   * it did not begin with the whole list.
   */
  readonly listed: boolean | undefined;
  /** What opening the Session answered after the delete: its error's tag, or that it opened. */
  readonly opened: string;
}

/** The file of the Project's own that the journey of a delete writes before the first message. */
export const projectsOwnFile = "notes-of-the-project.txt";

/** What the Session's stream has delivered so far, by id. */
export const heldOf = (updates: ReadonlyArray<SessionUpdate>) => ({
  items: new Map(updates.flatMap((update) => update.items).map((item) => [item.id, item])),
  turns: new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn])),
});

// How long the processes of a stopped Turn are given to end after the Turn has ended: the
// Harness Adapter's own limits, with some room.
const processesEndWithin = Duration.seconds(15);

/** Waits until none of the processes is left, or the time is up; those still left. */
export const awaitGone = Effect.fnUntraced(function* (seen: ReadonlyArray<string>) {
  const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(processesEndWithin);
  while (stillRunning(seen).length > 0 && (yield* Clock.currentTimeMillis) < until) {
    yield* Effect.sleep("200 millis");
  }
  return stillRunning(seen);
});

/**
 * Opens the Session's settings, which asks Claude Code for its start-up answer, and waits
 * until the answer declared Harness Options or the Harness Adapter's limit for it, with some
 * room, is up; what the settings told then, and the `claude` processes still running a while
 * after it.
 */
const awaitStartUp = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told = yield* Queue.unbounded<SettingsOfSession>();
  yield* client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runForEach((settings) => Queue.offer(told, settings)),
    Effect.forkScoped,
  );
  const answered = yield* Effect.gen(function* () {
    for (;;) {
      const settings = yield* Queue.take(told);
      if (settings.declared.options.length > 0) {
        return settings;
      }
    }
  }).pipe(Effect.timeoutOption(Duration.sum(startUpLimit, Duration.seconds(5))));
  return {
    declaredAtStart: Option.getOrUndefined(answered),
    leftAfterStartUp: yield* awaitGone(claudeProcesses()),
  };
});

/** The titles the rows of a Session give, each once, in their order. */
export const titlesOf = (rows: ReadonlyArray<SessionRow>): ReadonlyArray<string> => [
  ...new Set(rows.flatMap(({ title }) => (title === null ? [] : [title]))),
];

// How long the journey waits for the made title: the Host's limit for the title call, with
// some room.
const titleWithin = Duration.seconds(60);

/**
 * Follows the list of Projects and Sessions; the rows of the Session it told so far, and a
 * wait until it told the Session a second title, or the time for it is up.
 */
const followRows = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const rows: Array<SessionRow> = [];
  yield* client.OpenList().pipe(
    Stream.runForEach((update) =>
      Effect.sync(() => {
        if (update._tag === "WholeList") {
          rows.push(
            ...update.projects.flatMap(({ sessions }) =>
              sessions.filter((row) => row.id === sessionId),
            ),
          );
        } else if (
          (update._tag === "SessionStarted" || update._tag === "SessionRowChanged") &&
          update.row.id === sessionId
        ) {
          rows.push(update.row);
        }
      }),
    ),
    Effect.forkScoped,
  );
  const awaitTitle = Effect.fnUntraced(function* () {
    const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(titleWithin);
    while (titlesOf(rows).length < 2 && (yield* Clock.currentTimeMillis) < until) {
      yield* Effect.sleep("200 millis");
    }
    return titlesOf(rows);
  });
  return { rows, awaitTitle };
});

/**
 * Deletes the Session; the `claude` processes seen as it was asked and those left when the
 * Host answered, and then whether the list holds the Session and what opening it answers.
 */
const deleteNow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const runningAtDelete = claudeProcesses();
  yield* client.DeleteSession({ sessionId });
  const leftAtAnswer = stillRunning(runningAtDelete);
  const whole = yield* client.OpenList().pipe(Stream.runHead);
  // Undefined when the list did not begin with the whole list, which tells nothing.
  const listed =
    Option.isSome(whole) && whole.value._tag === "WholeList"
      ? whole.value.projects.some(({ sessions }) => sessions.some((row) => row.id === sessionId))
      : undefined;
  const opened = yield* client
    .OpenSession({ sessionId })
    .pipe(
      Stream.runHead,
      Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "opened" }),
    );
  return { runningAtDelete, leftAtAnswer, listed, opened } satisfies DeleteSeen;
});

/** Answers the Harness Request with the reply, at once or once it has waited `replyAfter`. */
const replyTo = (
  client: HostClient,
  sessionId: SessionId,
  itemId: SessionItemId,
  request: HarnessRequest["request"],
  reply: RequestReply | undefined,
  { replyAfter, words }: JourneyOptions,
) => {
  const answer =
    reply === undefined
      ? Effect.void
      : reply === "stop"
        ? client.StopTurn({ sessionId })
        : client.AnswerRequest({
            sessionId,
            itemId,
            answer: answerFor(reply, request, words ?? null),
          });
  return replyAfter === undefined
    ? answer
    : Effect.sleep(replyAfter).pipe(
        Effect.andThen(answer),
        Effect.catch((error) => Effect.logWarning("The answer was refused.", error)),
        Effect.forkScoped,
        Effect.asVoid,
      );
};

/**
 * Sends each message in the Session once the Turn before has ended, and follows the Session
 * until the last Turn ended, or with `cutLastTurn` until its answer streams. With
 * `stopFirstTurn`, it stops the first Turn once its answer streams.
 */
const sendEach = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  messages: ReadonlyArray<string>,
  options: JourneyOptions,
  loseConversation: (
    conversationId: string | null,
  ) => Effect.Effect<void, NoConversationNamed | PlatformError.PlatformError>,
  inWorkingFolder: () => ReadonlyArray<string>,
  betweenTurns: (conversationId: string | null) => Effect.Effect<void>,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const messageIds: Array<SessionItemId> = [];
  let sentIntoId: SessionItemId | undefined;
  let runningDuringTurn: ReadonlyArray<string> = [];
  let runningWhenStopped: ReadonlyArray<string> = [];
  let leftAfterTurnStop: ReadonlyArray<string> = [];
  // The replies given so far, over every Turn, and what the scratch folder held at each.
  let replied = 0;
  const inWorkingFolderAtReplies: Array<ReadonlyArray<string>> = [];
  const nextReply = () => {
    const replies = options.replies ?? [];
    const reply = replies[Math.min(replied, replies.length - 1)];
    replied += 1;
    inWorkingFolderAtReplies.push(inWorkingFolder());
    return reply;
  };
  for (const [index, text] of messages.entries()) {
    if (index === 1) {
      const [first] = heldOf(updates).turns.values();
      yield* betweenTurns(first?.conversation.conversationId ?? null);
      if (options.loseConversation === true) {
        yield* loseConversation(first?.conversation.conversationId ?? null);
      }
    }
    const messageId = SessionItemId.make(randomUUID());
    messageIds.push(messageId);
    yield* client.SendMessage({ sessionId, itemId: messageId, text });
    const last = index === messages.length - 1;
    const stopTurn = index === 0 && options.stopFirstTurn === true;
    const sendInto = index === 0 ? options.sendWhileRunning : undefined;
    const stopAfterSending = sendInto?.thenStop === true;
    // The last Turn is cut once its answer streams, by the Host's stop or by a delete.
    const cutWhileStreaming = last && options.cutLastTurn !== undefined;
    let stopped = false;
    const answered = new Set<SessionItemId>();
    // Answers each Harness Request that is open, once, with the next reply.
    const reply = Effect.fnUntraced(function* () {
      for (const item of heldOf(updates).items.values()) {
        if (
          item.content._tag === "HarnessRequest" &&
          item.closing === null &&
          !answered.has(item.id)
        ) {
          answered.add(item.id);
          yield* replyTo(client, sessionId, item.id, item.content.request, nextReply(), options);
        }
      }
    });
    const holds = (kind: "AnswerText" | "ToolCall", open: boolean) => {
      const { items } = heldOf(updates);
      const turnId = items.get(messageId)?.turnId;
      return [...items.values()].some(
        (item) =>
          item.turnId === turnId && item.content._tag === kind && (!open || item.closing === null),
      );
    };
    const answering = () => holds("AnswerText", false);
    // Sends the message into the running Turn once it is time to.
    const sendIntoWhenDue = Effect.fnUntraced(function* () {
      if (sendInto === undefined || sentIntoId !== undefined) {
        return;
      }
      if (sendInto.when === "toolRuns" ? holds("ToolCall", true) : answering()) {
        sentIntoId = SessionItemId.make(randomUUID());
        yield* client.SendMessage({ sessionId, itemId: sentIntoId, text: sendInto.text });
      }
    });
    // Stops the Turn as the user does once its answer streams, or once the message sent into
    // it is saved, when asked.
    const stopWhenDue = Effect.fnUntraced(function* () {
      const due = (stopTurn && answering()) || (stopAfterSending && sentIntoId !== undefined);
      if (due && !stopped) {
        stopped = true;
        runningWhenStopped = claudeProcesses();
        yield* client.StopTurn({ sessionId });
      }
    });
    const ended = () =>
      [...heldOf(updates).turns.values()].filter((turn) => turn.end !== null).length > index;
    yield* Effect.gen(function* () {
      while (!ended() && !(cutWhileStreaming && answering())) {
        updates.push(yield* Queue.take(received));
        yield* reply();
        if (last && answering() && runningDuringTurn.length === 0) {
          runningDuringTurn = claudeProcesses();
        }
        yield* sendIntoWhenDue();
        yield* stopWhenDue();
      }
      // A reply that still waits ends with its Turn, so that it reaches no later one.
    }).pipe(Effect.timeout("3 minutes"), Effect.scoped);
    if (stopTurn || stopAfterSending) {
      leftAfterTurnStop = yield* awaitGone(runningWhenStopped);
    }
  }
  return {
    updates,
    messageIds,
    sentIntoId,
    runningDuringTurn,
    runningWhenStopped,
    leftAfterTurnStop,
    inWorkingFolderAtReplies,
  };
});

/**
 * Runs the journey against the Harness behind `sdk`: a Host on a throwaway Data Folder, a
 * Project for an empty scratch folder, a Session and the messages, one Turn each.
 */
export const liveJourney = Effect.fn("liveJourney")(function* (
  sdk: AgentSdk,
  messages: ReadonlyArray<string>,
  options: JourneyOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  if (options.askRules !== undefined) {
    mkdirSync(join(workingFolder, ".claude"));
    writeFileSync(
      join(workingFolder, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { ask: options.askRules } }),
    );
  }
  if (options.cutLastTurn === "delete") {
    writeFileSync(join(workingFolder, projectsOwnFile), "The Project's own notes.\n");
  }
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  // Claude Code keeps a conversation in a file named by its id, in a folder of its projects
  // named after the working folder's real path.
  const lostFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-lost-" });
  const loseConversation = (conversationId: string | null) =>
    Effect.gen(function* () {
      if (conversationId === null || !isUuid(conversationId)) {
        return yield* new NoConversationNamed({ workingFolder });
      }
      const claudeFolder = process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude");
      const projectFolder = projectFolderName(realpathSync(workingFolder));
      const file = join(claudeFolder, "projects", projectFolder, `${conversationId}.jsonl`);
      yield* fs.rename(file, join(lostFolder, `${conversationId}.jsonl`));
    });
  const hostOn = startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk })],
  });

  const { sessionId, ...sent } = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* hostOn;
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const session = yield* client.StartSession({ projectId: project.id });
      const rows = yield* followRows(client, session.id);
      const startUp = yield* awaitStartUp(client, session.id);
      yield* client.ChangeSessionSettings({
        sessionId: session.id,
        ...(options.permissionMode === undefined
          ? null
          : { permissionMode: options.permissionMode }),
        ...(options.plan === undefined ? null : { plan: options.plan }),
        ...(options.picks === undefined ? null : { picks: options.picks }),
      });
      const sent = yield* sendEach(
        client,
        session.id,
        messages,
        options,
        loseConversation,
        () => readdirSync(workingFolder),
        (conversationId) =>
          options.betweenTurns === undefined
            ? Effect.void
            : options.betweenTurns({
                client,
                sessionId: session.id,
                conversationId,
                workingFolder,
                awaitTitle: rows.awaitTitle(),
              }),
      );
      if (options.awaitTitle === true) {
        yield* rows.awaitTitle();
      }
      const deleted =
        options.cutLastTurn === "delete" ? yield* deleteNow(client, session.id) : undefined;
      // A deleted Session has no settings left to read.
      const settingsAfter =
        deleted === undefined
          ? (yield* client
              .OpenSessionSettings({ sessionId: session.id })
              .pipe(Stream.runHead, Effect.map(Option.getOrThrow))).settings
          : undefined;
      return {
        sessionId: session.id,
        ...startUp,
        ...sent,
        deleted,
        rowsTold: [...rows.rows],
        settingsAfter,
      };
    }),
  );
  const leftAfterStop = [
    ...new Set([...stillRunning(sent.runningDuringTurn), ...claudeProcesses()]),
  ];
  const afterRestart =
    options.cutLastTurn === "stopHost"
      ? yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn;
            const client = yield* connectToHost({ url: host.url, access });
            const head = yield* client.OpenSession({ sessionId }).pipe(Stream.runHead);
            return Option.isSome(head) && head.value._tag === "WholeSession"
              ? head.value
              : undefined;
          }),
        )
      : undefined;
  return {
    ...sent,
    leftAfterStop,
    afterRestart,
    workingFolder: [realpathSync(workingFolder), workingFolder],
    inWorkingFolder: yield* fs.readDirectory(workingFolder),
  } satisfies JourneyResult;
}, Effect.provide(NodeFileSystem.layer));

export interface SessionsAtOnceResult {
  /** For each Session, every update its stream delivered while the Host ran, the whole Session first. */
  readonly updates: ReadonlyArray<ReadonlyArray<SessionUpdate>>;
  /**
   * The `claude` processes, and those they started, seen while a Turn of every Session ran at
   * once: the look that found the most Claude Code processes.
   */
  readonly runningTogether: ReadonlyArray<string>;
  /** How many of those were Claude Code itself. */
  readonly claudeTogether: number;
  /**
   * The processes left after the Host stopped: those seen at any look while the Host ran that
   * still run, wherever they now hang, and any `claude` process still below this one.
   */
  readonly leftAfterStop: ReadonlyArray<string>;
}

// Whether a process, as `claudeProcesses` describes it, is Claude Code itself.
const isClaudeEntry = (entry: string): boolean => isClaudeCommand(entry.replace(/^\d+ /u, ""));

/**
 * Sends the messages of one Session, each once the Turn before has ended, and follows the
 * Session until its last Turn has ended; every update it delivered. After each update it
 * tells `onUpdate` whether a Turn of the Session runs.
 */
const sendInOneOf = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  messages: ReadonlyArray<string>,
  onUpdate: (running: boolean) => Effect.Effect<void>,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const turns = () => [...heldOf(updates).turns.values()];
  for (const [index, text] of messages.entries()) {
    yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
    while (turns().filter((turn) => turn.end !== null).length <= index) {
      updates.push(yield* Queue.take(received));
      yield* onUpdate(turns().some((turn) => turn.end === null));
    }
  }
  return updates;
});

/**
 * Runs Turns in several Sessions at once against the Harness behind `sdk`: a Host on a
 * throwaway Data Folder, a Project for an empty scratch folder, one Session in it for each
 * list of messages, and in each Session its messages, one Turn each, all Sessions at once;
 * then the Host stops. It looks at the `claude` processes every 200 milliseconds while the
 * Host runs, and gives up on the run after five minutes.
 */
export const liveSessionsAtOnce = Effect.fn("liveSessionsAtOnce")(function* (
  sdk: AgentSdk,
  messagesOfEach: ReadonlyArray<ReadonlyArray<string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-data-" });
  const workingFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-live-work-" });
  const access = Redacted.make(randomBytes(24).toString("base64url"));
  let runningTogether: ReadonlyArray<string> = [];
  // Every process seen at a look, so that one of a Turn that ran apart is checked too.
  const seenEver = new Set<string>();
  const updates = yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder,
        port: 0,
        access,
        modules: [claudeCodeAdapter({ sdk })],
      });
      const client = yield* connectToHost({ url: host.url, access });
      const project = yield* client.ProjectForFolder({ folder: workingFolder });
      const sessions = yield* Effect.forEach(messagesOfEach, () =>
        client.StartSession({ projectId: project.id }),
      );
      // The Sessions whose Turn runs, as their updates tell it.
      const running = new Set<SessionId>();
      const look = Effect.sync(() => {
        const seen = claudeProcesses();
        for (const entry of seen) {
          seenEver.add(entry);
        }
        if (
          running.size === sessions.length &&
          seen.filter(isClaudeEntry).length > runningTogether.filter(isClaudeEntry).length
        ) {
          runningTogether = seen;
        }
      });
      yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep("200 millis"), look)));
      return yield* Effect.forEach(
        sessions,
        (session, index) =>
          sendInOneOf(client, session.id, messagesOfEach[index] ?? [], (runs) =>
            Effect.sync(() => {
              if (runs) {
                running.add(session.id);
              } else {
                running.delete(session.id);
              }
            }),
          ),
        { concurrency: "unbounded" },
      );
    }).pipe(Effect.timeout("5 minutes")),
  );
  return {
    updates,
    runningTogether,
    claudeTogether: runningTogether.filter(isClaudeEntry).length,
    leftAfterStop: [...new Set([...stillRunning([...seenEver]), ...claudeProcesses()])],
  } satisfies SessionsAtOnceResult;
}, Effect.provide(NodeFileSystem.layer));
