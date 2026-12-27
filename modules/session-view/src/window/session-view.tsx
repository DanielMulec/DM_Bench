import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { WindowClient } from "@dm-bench/core/client";
import type { MainViewProps, WindowServices } from "@dm-bench/core/frame";
import { text } from "@dm-bench/core/texts";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";
import { MessageScroller } from "@dm-bench/ui/message-scroller";
import type {
  ProjectId,
  RequestAnswer,
  SessionItem,
  SessionItemId,
  SettingsChange,
} from "@dm-bench/core/shapes";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import { Effect, Exit } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { KeyboardEvent } from "react";

import {
  makeSessionAtoms,
  shownSession,
  subagentTask,
  turnRunning,
  waitingRequests,
} from "../client.ts";
import type { ConnectionFailure, NotAnswered, NotChanged, NotSent, ShownEntry } from "../client.ts";
import { Bubble, bubbleStateOf } from "./bubble.tsx";
import { MessageBox } from "./message-box.tsx";
import { RequestCard } from "./request-card.tsx";
import { TurnView } from "./turn.tsx";
import type { NoticeActions } from "./turn.tsx";

const Entry = ({
  entry,
  harness,
  actions,
}: {
  readonly entry: ShownEntry;
  readonly harness: MainViewProps["harness"];
  readonly actions: NoticeActions;
}) =>
  entry._tag === "Message" ? (
    <Bubble id={entry.id} state={entry.sending ? "sending" : bubbleStateOf(entry.closing)}>
      {entry.text}
    </Bubble>
  ) : (
    <TurnView shown={entry} harness={harness} actions={actions} />
  );

/** A Client Request of the message box or of a request card that was not carried out, and why. */
type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered }
  | { readonly _tag: "NotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "NotChanged"; readonly why: NotChanged };

const unreachableTexts = {
  NotSent: "session.notSent.unreachable",
  NotAnswered: "session.notAnswered.unreachable",
  NotStopped: "session.notStopped.unreachable",
  NotChanged: "session.notChanged.unreachable",
} as const;

const refusalText = (failed: FailedRequest): string | undefined => {
  if (failed.why._tag !== "Refused") {
    return undefined;
  }
  switch (failed._tag) {
    case "NotSent":
      return text(`session.refused.${failed.why.reason}`);
    case "NotAnswered":
      return text(`session.answerRefused.${failed.why.reason}`);
    case "NotChanged":
      return text(`session.settingsRefused.${failed.why.reason}`);
    case "NotStopped":
      return undefined;
  }
};

const failedRequestText = (failed: FailedRequest): string => {
  const refusal = refusalText(failed);
  if (refusal !== undefined) {
    return refusal;
  }
  return failed.why._tag === "AccessRefused"
    ? text("problem.hostRefused", { detail: failed.why.detail })
    : text(unreachableTexts[failed._tag]);
};

const failureOrNotReached = <E,>(
  exit: Exit.Failure<unknown, E>,
): E | { readonly _tag: "NotReached"; readonly detail: string } => {
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  return failure?._tag === "Fail"
    ? failure.error
    : { _tag: "NotReached", detail: String(exit.cause) };
};

const heldBecause = (
  draft: string,
  running: boolean,
  harness: MainViewProps["harness"],
): string | undefined => {
  if (!running) {
    return undefined;
  }
  if (harness?.capabilities.includes("messageWhileTurnRuns") !== true) {
    return text("session.turnRunning");
  }
  return startsWithSlashCommand(draft) ? text("session.slashCommandWhileTurnRuns") : undefined;
};

/**
 * Makes the session view on the Window's runtime, once, when the Window starts: the Session's
 * messages and Turns in one column over the message box, whose place a Harness Request that
 * waits for the user's answer takes. While a Turn runs, the message box sends into it where
 * the Harness takes a message while a Turn runs, but a Slash Command stays in the message box
 * until the Turn has ended. What the user typed and did not send stays with its Session for
 * the page's life. The list follows its end again when the user sends a message or a Harness
 * Request comes up.
 */
export const makeSessionView = ({ runtime }: WindowServices) => {
  const atomsOf = makeSessionAtoms(runtime);
  const startSessionInProject = Atom.keepAlive(
    runtime.fn(
      (projectId: ProjectId) =>
        Effect.flatMap(WindowClient, (window) => window.startSession(projectId)),
      { concurrent: false },
    ),
  );

  const SessionView = ({ open, harness }: MainViewProps) => {
    const atoms = atomsOf(open.session.ref);
    const record = AsyncResult.getOrElse(useAtomValue(atoms.record), () => undefined);
    const pending = useAtomValue(atoms.pending);
    const send = useAtomSet(atoms.send, { mode: "promiseExit" });
    const stopTurn = useAtomSet(atoms.stop, { mode: "promiseExit" });
    const answerRequest = useAtomSet(atoms.answer, { mode: "promiseExit" });
    const newSession = useAtomSet(startSessionInProject);
    const actions: NoticeActions = {
      startSession: () => newSession(open.project.ref.projectId),
      starting: AsyncResult.isWaiting(useAtomValue(startSessionInProject)),
    };
    const settings = AsyncResult.getOrElse(useAtomValue(atoms.settings), () => undefined);
    const setSettings = useAtomSet(atoms.changeSettings, { mode: "promiseExit" });
    const [draft, setDraft] = useAtom(atoms.draft);
    const [failed, setFailed] = useState<FailedRequest | undefined>(undefined);
    const [busyRequest, setBusyRequest] = useState<SessionItemId | undefined>(undefined);
    const running = turnRunning(record, pending);
    const [settingsChangesUnderway, setSettingsChangesUnderway] = useState(0);
    const waiting = waitingRequests(record);
    const request = waiting[0];
    const [messagesSentHere, setMessagesSentHere] = useState(0);
    const [lastShownRequest, setLastShownRequest] = useState(request?.id);
    if (request !== undefined && request.id !== lastShownRequest) {
      setLastShownRequest(request.id);
    }

    const returnToTheMessageBoxUnlessAnotherBegun = (message: string) =>
      setDraft((current) => (current === "" ? message : current));

    const submit = async () => {
      const message = draft;
      const staysInTheMessageBox =
        message.trim().length === 0 ||
        heldBecause(message, running, harness) !== undefined ||
        settingsChangesUnderway > 0;
      if (staysInTheMessageBox) {
        return;
      }
      setDraft("");
      setFailed(undefined);
      setMessagesSentHere((count) => count + 1);
      const result = await send(message);
      if (Exit.isFailure(result)) {
        returnToTheMessageBoxUnlessAnotherBegun(message);
        setFailed({ _tag: "NotSent", why: failureOrNotReached(result) });
      }
    };

    const stop = async () => {
      setFailed(undefined);
      const stopped = await stopTurn();
      if (Exit.isFailure(stopped)) {
        setFailed({ _tag: "NotStopped", why: failureOrNotReached(stopped) });
      }
    };

    const changeSettings = async (change: SettingsChange) => {
      setFailed(undefined);
      setSettingsChangesUnderway((count) => count + 1);
      const changed = await setSettings(change);
      setSettingsChangesUnderway((count) => count - 1);
      if (Exit.isFailure(changed)) {
        setFailed({ _tag: "NotChanged", why: failureOrNotReached(changed) });
      }
    };

    const busyUnlessItFailed = async (
      item: SessionItem,
      work: () => Promise<FailedRequest | undefined>,
    ) => {
      setBusyRequest(item.id);
      setFailed(undefined);
      const failure = await work();
      if (failure !== undefined) {
        setFailed(failure);
        setBusyRequest(undefined);
      }
    };

    const answer = (item: SessionItem, given: RequestAnswer) =>
      busyUnlessItFailed(item, async () => {
        const answered = await answerRequest({ itemId: item.id, answer: given });
        return Exit.isFailure(answered)
          ? { _tag: "NotAnswered", why: failureOrNotReached(answered) }
          : undefined;
      });

    const stopFrom = (item: SessionItem) =>
      busyUnlessItFailed(item, async () => {
        const stopped = await stopTurn();
        return Exit.isFailure(stopped)
          ? { _tag: "NotStopped", why: failureOrNotReached(stopped) }
          : undefined;
      });

    const requestCardShown = request?.content._tag === "HarnessRequest";

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        void submit();
      }
    };

    return (
      <div className="flex h-full flex-col">
        <MessageScroller
          aria-label={text("session.items")}
          className="flex-1"
          contentClassName="mx-auto flex w-full max-w-[46rem] flex-col gap-1 px-4 pt-3 pb-8 max-md:px-3"
          jumpLabel={text("session.latest")}
          followKey={`${messagesSentHere} ${lastShownRequest ?? ""}`}
        >
          {shownSession(record, pending).map((entry) => (
            <Entry key={entry.id} entry={entry} harness={harness} actions={actions} />
          ))}
        </MessageScroller>
        <form
          className="mx-auto flex w-full max-w-[46rem] shrink-0 flex-col gap-2 px-4 pb-3 max-md:px-2 max-md:pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!requestCardShown) {
              void submit();
            }
          }}
        >
          {failed === undefined ? null : (
            <p role="alert" className="flex items-start gap-2 px-3 text-[13px] text-destructive">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {failedRequestText(failed)}
            </p>
          )}
          {request?.content._tag === "HarnessRequest" ? (
            <RequestCard
              key={request.id}
              item={request}
              request={request.content.request}
              subagentTask={request.subagent === null ? null : subagentTask(record, request)}
              waiting={waiting.length}
              busy={busyRequest === request.id}
              onAnswer={(given) => void answer(request, given)}
              onStop={() => void stopFrom(request)}
            />
          ) : (
            <MessageBox
              harness={harness}
              draft={draft}
              held={heldBecause(draft, running, harness)}
              onDraft={setDraft}
              onKeyDown={onKeyDown}
              running={running}
              onStop={() => void stop()}
              settings={settings}
              settling={settingsChangesUnderway > 0}
              onSettings={(change) => void changeSettings(change)}
            />
          )}
        </form>
      </div>
    );
  };

  return SessionView;
};
