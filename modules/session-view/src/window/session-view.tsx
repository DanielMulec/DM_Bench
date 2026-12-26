/**
 * The session view, variant A of the prototype ("answer first"): one centred column, the
 * user's message as a bubble on the right, the answer as plain text, and the message box at
 * the bottom.
 */
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { MainViewProps, WindowServices } from "@dm-bench/core/frame";
import type { Turn } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { Button } from "@dm-bench/ui/button";
import { Message, MessageContent } from "@dm-bench/ui/message";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import type { KeyboardEvent } from "react";

import { makeSessionAtoms, shownItems, turnRunning } from "../client.ts";
import type { NotSent, ShownItem } from "../client.ts";
import { AnswerText } from "./answer-text.tsx";

// The user's message, on the right. Until the Host's copy takes its place under the same
// id, it is shown as sending.
const Bubble = ({
  id,
  sending,
  children,
}: {
  readonly id: string;
  readonly sending: boolean;
  readonly children: string;
}) => (
  <Message align="end" data-item-id={id} data-state={sending ? "sending" : "saved"}>
    <MessageContent>
      <div className="max-w-[80%] self-end rounded-2xl bg-muted px-3 py-2 whitespace-pre-wrap group-data-[state=sending]/message:opacity-70">
        {children}
      </div>
    </MessageContent>
  </Message>
);

// A Turn that did not complete: one that failed, with the Harness's own words, or one that
// DM Bench's stop cut.
const TurnEnd = ({ turn }: { readonly turn: Turn }) => {
  const words = turn.end?.message ?? null;
  return (
    <div
      data-turn-end={turn.end?.reason}
      className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground"
    >
      {turn.end?.reason === "hostStopped" ? (
        <p>{text("session.turn.cut")}</p>
      ) : (
        <>
          <p>{text(words === null ? "session.turn.failedWithoutWords" : "session.turn.failed")}</p>
          {words === null ? null : <p className="whitespace-pre-wrap text-foreground">{words}</p>}
        </>
      )}
    </div>
  );
};

const Item = ({ shown }: { readonly shown: ShownItem }) => {
  if (shown._tag === "Pending") {
    return (
      <Bubble id={shown.message.id} sending>
        {shown.message.text}
      </Bubble>
    );
  }
  if (shown._tag === "TurnEnd") {
    return <TurnEnd turn={shown.turn} />;
  }
  const { content, closing, id } = shown.item;
  switch (content._tag) {
    case "UserMessage":
      return (
        <Bubble id={id} sending={false}>
          {content.text}
        </Bubble>
      );
    case "AnswerText":
      return (
        <Message data-item-id={id}>
          <MessageContent>
            <AnswerText text={content.text} arriving={closing === null} />
          </MessageContent>
        </Message>
      );
  }
};

const keyOf = (shown: ShownItem): string => {
  switch (shown._tag) {
    case "Pending":
      return shown.message.id;
    case "Saved":
      return shown.item.id;
    case "TurnEnd":
      return `turn-end-${shown.turn.id}`;
  }
};

const notSentText = (notSent: NotSent): string => {
  switch (notSent._tag) {
    case "Refused":
      return text(`session.refused.${notSent.reason}`);
    case "AccessRefused":
      return text("problem.hostRefused", { detail: notSent.detail });
    case "NotReached":
      return text("session.notSent.unreachable");
  }
};

/** Makes the session view on the Window's runtime, once, when the Window starts. */
export const makeSessionView = ({ runtime }: WindowServices) => {
  const atomsOf = makeSessionAtoms(runtime);

  const SessionView = ({ open, harness }: MainViewProps) => {
    const atoms = atomsOf(open.session.ref);
    const record = AsyncResult.getOrElse(useAtomValue(atoms.record), () => undefined);
    const pending = useAtomValue(atoms.pending);
    const send = useAtomSet(atoms.send, { mode: "promiseExit" });
    const [draft, setDraft] = useState("");
    const [notSent, setNotSent] = useState<NotSent | undefined>(undefined);
    const running = turnRunning(record, pending);

    const submit = async () => {
      const message = draft;
      // While a Turn runs, the message stays in the message box until the Turn has ended.
      if (message.trim().length === 0 || running) {
        return;
      }
      setDraft("");
      setNotSent(undefined);
      const sent = await send(message);
      if (Exit.isFailure(sent)) {
        // A message that was not sent returns to the message box, with the reason, unless
        // the user has begun another one there.
        setDraft((current) => (current === "" ? message : current));
        const failure = sent.cause.reasons.find((reason) => reason._tag === "Fail");
        setNotSent(
          failure?._tag === "Fail"
            ? failure.error
            : { _tag: "NotReached", detail: String(sent.cause) },
        );
      }
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        void submit();
      }
    };

    return (
      <div className="flex h-full flex-col">
        <section aria-label={text("session.items")} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
            {shownItems(record, pending).map((shown) => (
              <Item key={keyOf(shown)} shown={shown} />
            ))}
          </div>
        </section>
        <form
          className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {notSent === undefined ? null : (
            <p role="alert" className="text-sm text-destructive">
              {notSentText(notSent)}
            </p>
          )}
          {running ? (
            <p role="status" className="text-sm text-muted-foreground">
              {text("session.turnRunning")}
            </p>
          ) : null}
          <div className="flex items-end gap-2 rounded-xl border border-border p-2">
            <textarea
              aria-label={text("session.messageBox")}
              placeholder={
                harness === null
                  ? text("session.messageBox")
                  : text("session.messageBox.placeholder", { harness: harness.name })
              }
              rows={2}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              className="min-h-10 flex-1 resize-none bg-transparent px-1 text-sm outline-none"
            />
            <Button type="submit" disabled={running}>
              {text("session.send")}
            </Button>
          </div>
        </form>
      </div>
    );
  };

  return SessionView;
};
