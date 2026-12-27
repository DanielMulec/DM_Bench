/**
 * The session view, variant A of the prototype ("answer first"): one centred column, the
 * user's message as a bubble on the right, each Turn with its work and its answer as plain
 * text, and the message box at the bottom, with what the Session is set to, whose place a
 * Harness Request that waits for the user's answer takes. While a Turn runs, the message box
 * sends into it where the Harness takes a message while a Turn runs, but for a command of the
 * Harness, which stays in the message box until the Turn has ended. What the user typed and did
 * not send stays with its Session while another one is open, for the page's life. The list
 * opens at its end and follows it while it grows, until the user scrolls up, and again once the
 * user is back at the end.
 */
import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import { WindowClient } from "@dm-bench/core/client";
import type { MainViewProps, WindowServices } from "@dm-bench/core/frame";
import { text } from "@dm-bench/core/texts";
import { Button } from "@dm-bench/ui/button";
import { MessageScroller } from "@dm-bench/ui/message-scroller";
import type {
  ProjectId,
  RequestAnswer,
  SessionItem,
  SessionItemId,
  SettingsChange,
  SettingsOfSession,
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
  waitingRequest,
} from "../client.ts";
import type { ConnectionFailure, NotAnswered, NotChanged, NotSent, ShownEntry } from "../client.ts";
import { Bubble, bubbleStateOf } from "./bubble.tsx";
import { RequestCard } from "./request-card.tsx";
import { SettingsControls } from "./settings-controls.tsx";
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

// The Host's reason for a refusal, in DM Bench's words.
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

// The failure of what the user asked, or the cause in its own words when it was no failure.
const failureOf = <E,>(
  exit: Exit.Failure<unknown, E>,
): E | { readonly _tag: "NotReached"; readonly detail: string } => {
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  return failure?._tag === "Fail"
    ? failure.error
    : { _tag: "NotReached", detail: String(exit.cause) };
};

/**
 * Why the message in the message box is not sent now, or undefined when it is: while a Turn
 * runs, a Harness that takes no message while a Turn runs takes none, and one that does takes
 * no Slash Command.
 */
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

// The message box, with what the Session is set to below the text, and Stop beside Send
// while a Turn runs.
const MessageBox = ({
  draft,
  harness,
  held,
  onDraft,
  onKeyDown,
  onSettings,
  onStop,
  running,
  settings,
  settling,
}: {
  readonly draft: string;
  readonly harness: MainViewProps["harness"];
  /** Why the message is not sent now, when it is not. */
  readonly held: string | undefined;
  readonly onDraft: (draft: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onSettings: (change: SettingsChange) => void;
  readonly onStop: () => void;
  readonly running: boolean;
  /** What the Session is set to, once the Host has told it. */
  readonly settings: SettingsOfSession | undefined;
  /** Whether a change of what the Session is set to is on its way, which a message waits for. */
  readonly settling: boolean;
}) => (
  <>
    {held === undefined ? null : (
      <p role="status" className="text-sm text-muted-foreground">
        {held}
      </p>
    )}
    <div className="flex flex-col gap-2 rounded-xl border border-border p-2">
      <textarea
        aria-label={text("session.messageBox")}
        placeholder={
          harness === null
            ? text("session.messageBox")
            : text("session.messageBox.placeholder", { harness: harness.name })
        }
        rows={2}
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-h-10 resize-none bg-transparent px-1 text-sm outline-none"
      />
      <div className="flex items-center gap-2">
        {settings === undefined ? null : (
          <SettingsControls
            shown={settings}
            lockedBecause={running ? text("session.settings.turnRunning") : undefined}
            onChange={onSettings}
          />
        )}
        <div className="ml-auto flex items-center gap-2">
          {running ? (
            <Button type="button" variant="outline" onClick={onStop}>
              {text("session.stop")}
            </Button>
          ) : null}
          <Button type="submit" disabled={held !== undefined || settling}>
            {text("session.send")}
          </Button>
        </div>
      </div>
    </div>
  </>
);

/** Makes the session view on the Window's runtime, once, when the Window starts. */
export const makeSessionView = ({ runtime }: WindowServices) => {
  const atomsOf = makeSessionAtoms(runtime);
  // Starts a new Session in the open Session's Project and opens it, as the Project's control
  // in the sidebar does; the frame says why when it did not happen.
  const startSession = Atom.keepAlive(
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
    const newSession = useAtomSet(startSession);
    const actions: NoticeActions = {
      startSession: () => newSession(open.project.ref.projectId),
      starting: AsyncResult.isWaiting(useAtomValue(startSession)),
    };
    const settings = AsyncResult.getOrElse(useAtomValue(atoms.settings), () => undefined);
    const setSettings = useAtomSet(atoms.changeSettings, { mode: "promiseExit" });
    // What the user typed stays with its Session, also while a request card takes the
    // message box's place and while another Session is open.
    const [draft, setDraft] = useAtom(atoms.draft);
    const [failed, setFailed] = useState<FailedRequest | undefined>(undefined);
    // The request an answer or a stop is on its way for, until the Host has taken it.
    const [busyRequest, setBusyRequest] = useState<SessionItemId | undefined>(undefined);
    const running = turnRunning(record, pending);
    // The changes of what the Session is set to that are on their way; a message is not sent
    // before they have arrived, so that its Turn starts as the user set the Session.
    const [settling, setSettling] = useState(0);
    const request = waitingRequest(record);

    const submit = async () => {
      const message = draft;
      // A message that is not sent now stays in the message box, with the reason beside it.
      if (
        message.trim().length === 0 ||
        heldBecause(message, running, harness) !== undefined ||
        settling > 0
      ) {
        return;
      }
      setDraft("");
      setFailed(undefined);
      const sent = await send(message);
      if (Exit.isFailure(sent)) {
        // A message that was not sent returns to the message box, with the reason, unless
        // the user has begun another one there.
        setDraft((current) => (current === "" ? message : current));
        setFailed({ _tag: "NotSent", why: failureOf(sent) });
      }
    };

    const stop = async () => {
      setFailed(undefined);
      const stopped = await stopTurn();
      if (Exit.isFailure(stopped)) {
        setFailed({ _tag: "NotStopped", why: failureOf(stopped) });
      }
    };

    const changeSettings = async (change: SettingsChange) => {
      setFailed(undefined);
      setSettling((count) => count + 1);
      const changed = await setSettings(change);
      setSettling((count) => count - 1);
      if (Exit.isFailure(changed)) {
        setFailed({ _tag: "NotChanged", why: failureOf(changed) });
      }
    };

    // The card stays until the Host's record closes the request; meanwhile it takes nothing
    // more, unless what it sent failed.
    const busyFor = async (item: SessionItem, work: () => Promise<FailedRequest | undefined>) => {
      setBusyRequest(item.id);
      setFailed(undefined);
      const failure = await work();
      if (failure !== undefined) {
        setFailed(failure);
        setBusyRequest(undefined);
      }
    };

    const answer = (item: SessionItem, given: RequestAnswer) =>
      busyFor(item, async () => {
        const answered = await answerRequest({ itemId: item.id, answer: given });
        return Exit.isFailure(answered)
          ? { _tag: "NotAnswered", why: failureOf(answered) }
          : undefined;
      });

    const stopFrom = (item: SessionItem) =>
      busyFor(item, async () => {
        const stopped = await stopTurn();
        return Exit.isFailure(stopped)
          ? { _tag: "NotStopped", why: failureOf(stopped) }
          : undefined;
      });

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
          contentClassName="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6"
        >
          {shownSession(record, pending).map((entry) => (
            <Entry key={entry.id} entry={entry} harness={harness} actions={actions} />
          ))}
        </MessageScroller>
        <form
          className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {failed === undefined ? null : (
            <p role="alert" className="text-sm text-destructive">
              {failedRequestText(failed)}
            </p>
          )}
          {request?.content._tag === "HarnessRequest" ? (
            <RequestCard
              key={request.id}
              item={request}
              request={request.content.request}
              subagentTask={request.subagent === null ? null : subagentTask(record, request)}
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
              settling={settling > 0}
              onSettings={(change) => void changeSettings(change)}
            />
          )}
        </form>
      </div>
    );
  };

  return SessionView;
};
