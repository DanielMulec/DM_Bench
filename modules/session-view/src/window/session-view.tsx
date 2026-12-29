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
  Turn,
} from "@dm-bench/core/shapes";
import { heldBackCommandOf, listedInTheMenu, startsWithSlashCommand } from "@dm-bench/core/shapes";
import { Effect, Exit } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { KeyboardEvent } from "react";

import {
  makeSessionAtoms,
  openTasksOf,
  shownSession,
  openTaskOf,
  storedImagesOf,
  subagentTask,
  todoListOf,
  openTurnOf,
  turnRunning,
  waitingRequests,
} from "../client.ts";
import type {
  ConnectionFailure,
  NotAnswered,
  NotChanged,
  NotSent,
  PanelOpening,
  ShownEntry,
} from "../client.ts";
import { ImageDropArea, useImageIntake } from "./image-intake.tsx";
import { refusedFileText } from "./image-texts.ts";
import { BackgroundDock } from "./background-dock.tsx";
import { BoxNotices } from "./box-notices.tsx";
import { Bubble, bubbleStateOf } from "./bubble.tsx";
import { MessageBox } from "./message-box.tsx";
import { MessageImageReader, MessageImages } from "./message-images.tsx";
import { RequestCard } from "./request-card.tsx";
import { openedAt, SessionColumns } from "./session-columns.tsx";
import { useSlashMenu } from "./slash-menu.tsx";
import { OpenTaskRows } from "./task-rows-open.tsx";
import { TodoDock } from "./todo-dock.tsx";
import { TurnView } from "./turn.tsx";
import type { NoticeActions } from "./turn.tsx";

const Entry = ({
  entry,
  harness,
  actions,
  onShowChanges,
}: {
  readonly entry: ShownEntry;
  readonly harness: MainViewProps["harness"];
  readonly actions: NoticeActions;
  readonly onShowChanges: (at: PanelOpening) => void;
}) =>
  entry._tag === "Message" ? (
    <Bubble
      id={entry.id}
      state={entry.sending ? "sending" : bubbleStateOf(entry.closing)}
      images={<MessageImages images={entry.images} />}
    >
      {entry.text}
    </Bubble>
  ) : (
    <TurnView shown={entry} harness={harness} actions={actions} onShowChanges={onShowChanges} />
  );

/** A Client Request of the message box or of a request card that was not carried out, and why. */
type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered }
  | { readonly _tag: "NotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "TaskNotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "NotChanged"; readonly why: NotChanged };

const unreachableTexts = {
  NotSent: "session.notSent.unreachable",
  NotAnswered: "session.notAnswered.unreachable",
  NotStopped: "session.notStopped.unreachable",
  TaskNotStopped: "session.backgroundTasks.notStopped.unreachable",
  NotChanged: "session.notChanged.unreachable",
} as const;

// A Turn whose mode is not known, as after a plan approved in a mode not taken, is not said to run
// in a different one (#94).
const refusalText = (failed: FailedRequest, openTurn: Turn | undefined): string | undefined => {
  if (failed.why._tag !== "Refused") {
    return undefined;
  }
  switch (failed._tag) {
    case "NotSent":
      return failed.why.reason === "permissionModeChanged" && openTurn?.permissionMode === null
        ? text("session.refused.permissionModeUnknown")
        : text(`session.refused.${failed.why.reason}`);
    case "NotAnswered":
      return text(`session.answerRefused.${failed.why.reason}`);
    case "NotChanged":
      return text(`session.settingsRefused.${failed.why.reason}`);
    case "NotStopped":
    case "TaskNotStopped":
      return undefined;
  }
};

const failedRequestText = (failed: FailedRequest, openTurn: Turn | undefined): string => {
  const refusal = refusalText(failed, openTurn);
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

/** Makes the session view on the Window's runtime, once, when the Window starts. */
export const makeSessionView = ({ runtime }: WindowServices) => {
  const atomsOf = makeSessionAtoms(runtime);
  const startSessionInProject = Atom.keepAlive(
    runtime.fn(
      (projectId: ProjectId) =>
        Effect.flatMap(WindowClient, (window) => window.startSession(projectId)),
      { concurrent: false },
    ),
  );

  const SessionView = ({ open, harness, head, covered }: MainViewProps) => {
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
    const attached = useAtomValue(atoms.attached);
    const refusals = useAtomValue(atoms.refusedFiles).map(refusedFileText);
    const intake = useImageIntake(atoms, harness);
    const removeAttached = useAtomSet(atoms.removeAttached);
    const checkingFiles = useAtomValue(atoms.checkingFiles);
    const imagesReady = storedImagesOf(attached)._tag === "Some" && checkingFiles === 0;
    const setPanelAt = useAtomSet(atoms.panel);
    const [todoListOpen, setTodoListOpen] = useAtom(atoms.todoListOpen);
    const [tasksListOpen, setTasksListOpen] = useAtom(atoms.backgroundTasksOpen);
    const stoppingTasks = useAtomValue(atoms.stoppingTasks);
    const stopTask = useAtomSet(atoms.stopTask, { mode: "promiseExit" });
    const stopAllTasks = useAtomSet(atoms.stopAllTasks, { mode: "promiseExit" });
    const [failed, setFailed] = useState<FailedRequest | undefined>(undefined);
    const [busyRequest, setBusyRequest] = useState<SessionItemId | undefined>(undefined);
    const running = turnRunning(record, pending);
    const held = heldBecause(draft, running, harness);
    const [settingsChangesUnderway, setSettingsChangesUnderway] = useState(0);
    const waiting = waitingRequests(record);
    const request = waiting[0];
    const [sendAttempts, setSendAttempts] = useState(0);
    const [lastShownRequest, setLastShownRequest] = useState(request?.id);
    if (!covered && request !== undefined && request.id !== lastShownRequest) {
      setLastShownRequest(request.id);
    }

    const declaredCommands = settings?.declared.slashCommands ?? [];
    const heldBack = heldBackCommandOf(draft, declaredCommands);

    const submit = async () => {
      const staysInTheMessageBox =
        (draft.trim().length === 0 && attached.length === 0) ||
        !imagesReady ||
        heldBack !== null ||
        held !== undefined ||
        settingsChangesUnderway > 0;
      if (staysInTheMessageBox) {
        return;
      }
      setFailed(undefined);
      setSendAttempts((count) => count + 1);
      const result = await send();
      if (Exit.isFailure(result)) {
        setFailed({ _tag: "NotSent", why: failureOrNotReached(result) });
      }
    };

    const stop = async (
      what: "NotStopped" | "TaskNotStopped",
      stopping: () => Promise<Exit.Exit<void, ConnectionFailure>>,
    ) => {
      setFailed(undefined);
      const stopped = await stopping();
      if (Exit.isFailure(stopped)) {
        setFailed({ _tag: what, why: failureOrNotReached(stopped) });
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
        const task = openTaskOf(record, item)?.item.id;
        const stopped = await (task === undefined ? stopTurn() : stopTask(task));
        const what = task === undefined ? "NotStopped" : "TaskNotStopped";
        return Exit.isFailure(stopped)
          ? { _tag: what, why: failureOrNotReached(stopped) }
          : undefined;
      });

    const requestOnTheCard =
      request?.content._tag === "HarnessRequest"
        ? { item: request, asked: request.content.request }
        : undefined;

    const openTasks = openTasksOf(record);
    const docked = (
      <>
        <BackgroundDock
          tasks={openTasks}
          stopping={stoppingTasks}
          open={tasksListOpen}
          onOpen={setTasksListOpen}
          onStop={(task) => void stop("TaskNotStopped", () => stopTask(task))}
          onStopAll={() =>
            void stop("TaskNotStopped", () => stopAllTasks(openTasks.map(({ item }) => item.id)))
          }
        />
        <TodoDock
          todos={todoListOf(record)}
          active={running}
          open={todoListOpen}
          onOpen={setTodoListOpen}
          under={openTasks.length > 0}
        />
      </>
    );

    const failedAlert =
      failed === undefined ? null : (
        <p role="alert" className="flex items-start gap-2 px-3 text-[13px] text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {failedRequestText(failed, openTurnOf(record))}
        </p>
      );

    const slashMenu = useSlashMenu({
      commands: declaredCommands.filter((command) => listedInTheMenu(command, declaredCommands)),
      quietWithoutMatch: heldBack !== null,
      draft,
      onDraft: setDraft,
    });
    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (slashMenu.onKeyDown(event)) {
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        void submit();
      }
    };

    return (
      <ImageDropArea onDrop={intake.take}>
        <SessionColumns head={head} atoms={atoms} harness={harness} covered={covered}>
          <OpenTaskRows value={atoms.openTaskRows}>
            <MessageImageReader value={atoms.image}>
              <MessageScroller
                aria-label={text("session.items")}
                className="flex-1"
                contentClassName="mx-auto flex w-full max-w-[46rem] flex-col gap-1 px-4 pt-3 pb-8 max-md:px-3"
                jumpLabel={text("session.latest")}
                followKey={`${sendAttempts} ${lastShownRequest ?? ""}`}
              >
                {shownSession(record, pending).map((entry) => (
                  <Entry
                    key={entry.id}
                    entry={entry}
                    harness={harness}
                    actions={actions}
                    onShowChanges={(at) => setPanelAt(openedAt(at))}
                  />
                ))}
              </MessageScroller>
            </MessageImageReader>
          </OpenTaskRows>
          <form
            className="mx-auto flex w-full max-w-[46rem] shrink-0 flex-col gap-2 px-4 pb-3 max-md:px-2 max-md:pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (requestOnTheCard === undefined) {
                void submit();
              }
            }}
          >
            {requestOnTheCard !== undefined ? (
              <>
                {failedAlert}
                <BoxNotices notices={refusals} />
                <div className="flex flex-col">
                  {docked}
                  <RequestCard
                    key={requestOnTheCard.item.id}
                    item={requestOnTheCard.item}
                    request={requestOnTheCard.asked}
                    subagentTask={
                      requestOnTheCard.item.subagent === null
                        ? null
                        : subagentTask(record, requestOnTheCard.item)
                    }
                    waiting={waiting.length}
                    busy={busyRequest === requestOnTheCard.item.id}
                    onAnswer={(given) => void answer(requestOnTheCard.item, given)}
                    onStop={() => void stopFrom(requestOnTheCard.item)}
                  />
                </div>
              </>
            ) : (
              <MessageBox
                alert={failedAlert}
                docked={docked}
                harness={harness}
                draft={draft}
                held={held}
                heldBack={heldBack}
                slashMenu={slashMenu}
                attached={attached}
                imagesReady={imagesReady}
                notices={refusals}
                onAttach={intake.take}
                onPaste={intake.onPaste}
                onRemoveAttached={removeAttached}
                onDraft={setDraft}
                onKeyDown={onKeyDown}
                running={running}
                onStop={() => void stop("NotStopped", stopTurn)}
                settings={settings}
                settling={settingsChangesUnderway > 0}
                openTurn={openTurnOf(record)}
                onSettings={(change) => void changeSettings(change)}
              />
            )}
          </form>
        </SessionColumns>
      </ImageDropArea>
    );
  };

  return SessionView;
};
