import { useAtom, useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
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
import { heldBackCommandOf, listedInTheMenu } from "@dm-bench/core/shapes";
import { Effect, Exit, Option, Stream, SubscriptionRef } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import {
  makeSessionAtoms,
  openTasksOf,
  sendingBy,
  shownQueue,
  shownSession,
  openTaskOf,
  subagentTask,
  todoListOf,
  openTurnOf,
  waitingRequests,
  whileTurnRunsOf,
} from "../client.ts";
import type { NotCarriedOut, PanelOpening, SendKey, ShownEntry } from "../client.ts";
import { failedRequestText, failureOrNotReached, useFailedRequest } from "./failed-requests.ts";
import type { FailedRequest, UndoneStop } from "./failed-requests.ts";
import { ImageDropArea, useImageIntake } from "./image-intake.tsx";
import { refusedFileText } from "./image-texts.ts";
import { BackgroundDock } from "./background-dock.tsx";
import { BoxNotices } from "./box-notices.tsx";
import { Bubble } from "./bubble.tsx";
import { MessageBox } from "./message-box.tsx";
import { MessageImageReader, MessageImages } from "./message-images.tsx";
import { QueueDock } from "./queue-dock.tsx";
import { ContinuedLine } from "./quiet-notices.tsx";
import { RequestCard } from "./request-card.tsx";
import { openedAt, SessionColumns } from "./session-columns.tsx";
import { useSlashMenu } from "./slash-menu.tsx";
import { OpenTaskRows } from "./task-rows-open.tsx";
import { hasOpenTodo, TodoDock } from "./todo-dock.tsx";
import { TurnView } from "./turn.tsx";
import type { NoticeActions } from "./turn.tsx";
import { useQueue } from "./use-queue.ts";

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
}) => {
  switch (entry._tag) {
    case "Message":
      return (
        <Bubble id={entry.id} state={entry.state} images={<MessageImages images={entry.images} />}>
          {entry.text}
        </Bubble>
      );
    case "Continuation":
      return <ContinuedLine id={entry.id} />;
    case "Turn":
      return (
        <TurnView shown={entry} harness={harness} actions={actions} onShowChanges={onShowChanges} />
      );
  }
};

/** Makes the session view on the Window's runtime, once, when the Window starts. */
export const makeSessionView = ({ runtime }: WindowServices) => {
  const atomsOf = makeSessionAtoms(runtime);
  const benchSettings = runtime.atom(
    Stream.unwrap(
      Effect.map(WindowClient, (window) => SubscriptionRef.changes(window.benchSettings)),
    ),
  );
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
    const send = useAtomSet(atoms.send);
    const stopTurn = useAtomSet(atoms.stop, { mode: "promiseExit" });
    const answerRequest = useAtomSet(atoms.answer, { mode: "promiseExit" });
    const newSession = useAtomSet(startSessionInProject);
    const actions: NoticeActions = {
      startSession: () => newSession(open.project.ref.projectId),
      starting: AsyncResult.isWaiting(useAtomValue(startSessionInProject)),
    };
    const settings = AsyncResult.getOrElse(useAtomValue(atoms.settings), () => undefined);
    const setSettings = useAtomSet(atoms.changeSettings, { mode: "promiseExit" });
    const edited = useAtomValue(atoms.queue.editing);
    const written = edited === null ? atoms : atoms.queue.editOf(edited);
    useAtomMount(atoms.persistDraft);
    useAtomMount(written.persistDraft);
    const [draft, setDraft] = useAtom(written.draft);
    const attached = useAtomValue(written.attached);
    const refusals = useAtomValue(written.refusedFiles).map(refusedFileText);
    const intake = useImageIntake(written, harness);
    const removeAttached = useAtomSet(written.removeAttached);
    const imagesToSend = useAtomValue(written.imagesToSend);
    const imagesReady = Option.isSome(imagesToSend);
    const field = useRef<HTMLTextAreaElement>(null);
    const setPanelAt = useAtomSet(atoms.panel);
    const [todoListOpen, setTodoListOpen] = useAtom(atoms.todoListOpen);
    const [tasksListOpen, setTasksListOpen] = useAtom(atoms.backgroundTasksOpen);
    const stoppingTasks = useAtomValue(atoms.stoppingTasks);
    const stopTask = useAtomSet(atoms.stopTask, { mode: "promiseExit" });
    const stopAllTasks = useAtomSet(atoms.stopAllTasks, { mode: "promiseExit" });
    const [busyRequest, setBusyRequest] = useState<SessionItemId | undefined>(undefined);
    const enterSetting = Option.match(
      AsyncResult.getOrElse(useAtomValue(benchSettings), () => Option.none()),
      { onNone: () => null, onSome: (now) => now.enterWhileTurnRuns },
    );
    const stopAsked = useAtomValue(atoms.stopAsked)?.turnId ?? null;
    const whileTurnRuns = whileTurnRunsOf({
      record,
      pending,
      draft,
      harness,
      setting: enterSetting,
      stopAsked,
    });
    const sending = (key: SendKey) =>
      sendingBy(key, { record, setting: enterSetting, whileTurnRuns });
    const [queueOpen, setQueueOpen] = useAtom(atoms.queueOpen);
    const openTurn = openTurnOf(record);
    const todos = todoListOf(record);
    const [settingsChangesUnderway, setSettingsChangesUnderway] = useState(0);
    const waiting = waitingRequests(record);
    const request = waiting[0];
    const openTasks = openTasksOf(record);
    const [failed, setFailed] = useFailedRequest(atoms.notSent, { record, settings });
    const queue = useQueue(atoms.queue, {
      covered,
      field,
      harness,
      onFailed: setFailed,
      record,
      requestOpen: request !== undefined,
      stopAsked,
    });
    const notices = [...queue.notices, ...refusals];
    const [sendAttempts, setSendAttempts] = useState(0);
    const [lastShownRequest, setLastShownRequest] = useState(request?.id);
    if (!covered && request !== undefined && request.id !== lastShownRequest) {
      setLastShownRequest(request.id);
    }

    const declaredCommands = settings?.declared.slashCommands ?? [];
    const heldBack = heldBackCommandOf(draft, declaredCommands);

    const submit = (key: SendKey) => {
      const by = sending(key);
      const staysInTheMessageBox =
        (draft.trim().length === 0 && attached.length === 0) || !imagesReady || heldBack !== null;
      if (staysInTheMessageBox) {
        return;
      }
      if (edited !== null) {
        queue.saveEdit(
          draft,
          Option.getOrElse(imagesToSend, () => []),
        );
        return;
      }
      if (by === null || settingsChangesUnderway > 0) {
        return;
      }
      setFailed(undefined);
      queue.clearNotice();
      setSendAttempts((count) => count + 1);
      send(by);
    };

    const stop = async (
      undone: UndoneStop,
      stopping: () => Promise<Exit.Exit<void, NotCarriedOut>>,
    ) => {
      setFailed(undefined);
      const stopped = await stopping();
      if (Exit.isFailure(stopped)) {
        setFailed({ ...undone, why: failureOrNotReached(stopped) });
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
          ? { _tag: "NotAnswered", why: failureOrNotReached(answered), itemId: item.id }
          : undefined;
      });

    const stopFrom = (item: SessionItem) =>
      busyUnlessItFailed(item, async () => {
        const task = openTaskOf(record, item)?.item.id;
        const stopped = await (task === undefined ? stopTurn() : stopTask(task));
        const undone: UndoneStop =
          task === undefined
            ? { _tag: "NotStopped", turnId: item.turnId, request: item.id }
            : { _tag: "TaskNotStopped", itemIds: [task] };
        return Exit.isFailure(stopped)
          ? { ...undone, why: failureOrNotReached(stopped) }
          : undefined;
      });

    const requestOnTheCard =
      request?.content._tag === "HarnessRequest"
        ? { item: request, asked: request.content.request }
        : undefined;

    const docked = (
      <>
        <BackgroundDock
          tasks={openTasks}
          stopping={stoppingTasks}
          open={tasksListOpen}
          onOpen={setTasksListOpen}
          onStop={(task) =>
            void stop({ _tag: "TaskNotStopped", itemIds: [task] }, () => stopTask(task))
          }
          onStopAll={() => {
            const itemIds = openTasks.map(({ item }) => item.id);
            void stop({ _tag: "TaskNotStopped", itemIds }, () => stopAllTasks(itemIds));
          }}
        />
        <TodoDock
          todos={todos}
          active={whileTurnRuns !== null}
          open={todoListOpen}
          onOpen={setTodoListOpen}
          under={openTasks.length > 0}
        />
        <QueueDock
          actions={queue.actions}
          whole={queue.whole}
          queue={shownQueue(record, pending)}
          open={queueOpen}
          onOpen={setQueueOpen}
          under={openTasks.length > 0 || hasOpenTodo(todos)}
        />
      </>
    );

    const failedAlert =
      failed === undefined ? null : (
        <p role="alert" className="flex items-start gap-2 px-3 text-[13px] text-destructive">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {failedRequestText(failed)}
        </p>
      );

    const slashMenu = useSlashMenu({
      commands: declaredCommands.filter((command) => listedInTheMenu(command, declaredCommands)),
      besideHeldBack: heldBack !== null,
      draft,
      onDraft: setDraft,
    });
    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (slashMenu.onKeyDown(event)) {
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        submit(event.metaKey ? "CommandEnter" : "Enter");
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
                submit("Enter");
              }
            }}
          >
            {requestOnTheCard !== undefined ? (
              <>
                {failedAlert}
                <BoxNotices notices={notices} />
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
                editing={edited !== null}
                field={field}
                heldBack={heldBack}
                slashMenu={slashMenu}
                attached={attached}
                imageAt={atoms.image}
                imagesReady={imagesReady}
                notices={notices}
                onAttach={intake.take}
                onPaste={intake.onPaste}
                onRemoveAttached={removeAttached}
                onDraft={setDraft}
                onKeyDown={onKeyDown}
                whileTurnRuns={whileTurnRuns}
                enterKnown={sending("Enter") !== null}
                onStop={() =>
                  void stop(
                    { _tag: "NotStopped", turnId: openTurn?.id ?? null, request: null },
                    stopTurn,
                  )
                }
                settings={settings}
                settling={settingsChangesUnderway > 0}
                openTurn={openTurn}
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
