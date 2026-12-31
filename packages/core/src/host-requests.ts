import { Context, Deferred, Effect } from "effect";
import { RpcServer } from "effect/rpc";

import { BenchSettingsStore } from "./bench-settings.ts";
import { makeChangeLines } from "./change-lines.ts";
import { HostIdentity } from "./host-identity.ts";
import { Projects } from "./projects.ts";
import { Sending } from "./sending.ts";
import { windowAccess } from "./sending/message.ts";
import { SessionRecords } from "./session-records.ts";
import { Settings } from "./settings.ts";
import { HostRpcs } from "./shapes.ts";

const AnswerIsOut = Context.Reference<Deferred.Deferred<void>>("dm-bench/core/AnswerIsOut", {
  defaultValue: () => Deferred.makeUnsafe(),
});

export const hostHandlers = HostRpcs.toLayer(
  Effect.gen(function* () {
    const projects = yield* Projects;
    const identity = yield* HostIdentity;
    const records = yield* SessionRecords;
    const sending = yield* Sending;
    const settings = yield* Settings;
    const benchSettings = yield* BenchSettingsStore;
    const changeLines = yield* makeChangeLines;
    return HostRpcs.of({
      DescribeHost: () => identity.describe,
      OpenList: () => projects.openList,
      ProjectForFolder: ({ folder, requestId }) => projects.forFolder(requestId, folder),
      StartSession: ({ projectId, requestId }) => projects.startSession(requestId, projectId),
      OpenSession: ({ sessionId }) => records.open(sessionId),
      SendMessage: (message) =>
        Effect.flatMap(AnswerIsOut, (answered) =>
          sending.send({ ...message, answered, sentBy: windowAccess, queuedAs: null }),
        ),
      SendQueuedNow: (asked) =>
        Effect.flatMap(AnswerIsOut, (answered) => sending.sendQueuedNow({ ...asked, answered })),
      EditQueuedMessage: (edit) => sending.editQueued(edit),
      RemoveQueuedMessage: (asked) => sending.removeQueued(asked),
      MoveQueuedMessage: (asked) => sending.moveQueued(asked),
      ResumeQueue: (asked) => sending.resumeQueue(asked),
      StopTurn: (asked) => sending.stop(asked),
      StopBackgroundTask: (asked) => sending.stopTask(asked),
      StopAllBackgroundTasks: (asked) => sending.stopAllTasks(asked),
      AnswerRequest: (answer) =>
        Effect.flatMap(AnswerIsOut, (hostAnswered) => sending.answer({ ...answer, hostAnswered })),
      OpenSessionSettings: ({ sessionId }) => settings.open(sessionId),
      ChangeSessionSettings: (change) => sending.changeSettings(change),
      RenameSession: (asked) => sending.rename(asked),
      TellSessionSeen: (asked) => sending.seen(asked),
      OpenBenchSettings: () => benchSettings.open,
      ChangeBenchSettings: (change) => sending.changeBenchSettings(change),
      ChangeProjectTrust: ({ projectId, projectTrust, requestId }) =>
        projects.changeProjectTrust(requestId, projectId, projectTrust),
      DeleteSession: (asked) => sending.delete(asked),
      OpenChangedTurns: ({ sessionId }) => records.openChangedTurns(sessionId),
      ChangesOfTurn: ({ sessionId, turnId }) => changeLines(sessionId, turnId),
    });
  }),
);

/**
 * Answers the requests of an `RpcServer.Protocol`. The hand-over of a message begins once the answer
 * to the request that saved it is written out, or that request's Client is gone; no Client has to
 * confirm the answer.
 */
export const serveRequests = RpcServer.make(HostRpcs, {
  // Effect writes the answer out inside the effect it hands here (`onRequest` of `RpcServer.make`,
  // https://github.com/Effect-TS/effect/blob/main/packages/effect/src/rpc/RpcServer.ts).
  onRequest: (answering) =>
    Effect.suspend(() => {
      const answered = Deferred.makeUnsafe<void>();
      return answering.pipe(
        Effect.provideService(AnswerIsOut, answered),
        Effect.ensuring(Deferred.succeed(answered, undefined)),
      );
    }),
});
