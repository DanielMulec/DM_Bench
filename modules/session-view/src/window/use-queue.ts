import type { HeldRecord } from "@dm-bench/core/client";
import type { HarnessDescription, TurnId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { useAtom, useAtomMount, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import { sendNowDoesOf } from "../client.ts";
import type { QueueNotChanged, QueueNotice, SessionAtoms, ShownQueued } from "../client.ts";
import { failureOrNotReached } from "./failed-requests.ts";
import type { FailedRequest } from "./failed-requests.ts";
import type { WholeQueue } from "./queue-dock.tsx";
import type { QueueActions } from "./queue-row.tsx";

interface QueueInTheView {
  readonly record: HeldRecord | undefined;
  readonly harness: HarnessDescription | null;
  readonly stopAsked: TurnId | null;
  readonly requestOpen: boolean;
  /** Whether another page covers the Session, whose keys do nothing here then. */
  readonly covered: boolean;
  /** The message box's field, which an edit takes the focus to. */
  readonly field: RefObject<HTMLTextAreaElement | null>;
  readonly onFailed: (failed: FailedRequest | undefined) => void;
}

const isSendFirstKey = (event: KeyboardEvent): boolean =>
  event.key === "Enter" &&
  event.metaKey &&
  event.shiftKey &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.isComposing;

const namedImages = ({ images }: ShownQueued) =>
  images.map((image, place) => ({
    image,
    name: text("session.message.image", { number: String(place + 1) }),
  }));

const noticeText = (notice: QueueNotice, held: boolean): string =>
  text(
    notice === "waitsInFront" && held
      ? "session.queue.notice.waitsInPausedFront"
      : `session.queue.notice.${notice}`,
  );

/** What the user does with the Session's queue: in its rows, by ⌘⇧Enter and in the message box. */
export const useQueue = (
  atoms: SessionAtoms["queue"],
  { covered, field, harness, onFailed, record, requestOpen, stopAsked }: QueueInTheView,
) => {
  useAtomMount(atoms.followQueue);
  const [notice, setNotice] = useAtom(atoms.notice);
  const busy = useAtomValue(atoms.busy);
  const editing = useAtomValue(atoms.editing);
  const sendNow = useAtomSet(atoms.sendNow);
  const beginEdit = useAtomSet(atoms.beginEdit);
  const cancelEdit = useAtomSet(atoms.cancelEdit);
  const saveEdit = useAtomSet(atoms.saveEdit, { mode: "promiseExit" });
  const remove = useAtomSet(atoms.remove, { mode: "promiseExit" });
  const move = useAtomSet(atoms.move, { mode: "promiseExit" });
  const wholeIsBusy = useAtomValue(atoms.wholeIsBusy);
  const clearAll = useAtomSet(atoms.clearAll, { mode: "promiseExit" });
  const resume = useAtomSet(atoms.resume, { mode: "promiseExit" });

  const change = async (
    changing: () => Promise<Exit.Exit<unknown, QueueNotChanged>>,
    otherwise: "QueueNotChanged" | "QueueNotResumed" = "QueueNotChanged",
  ) => {
    onFailed(undefined);
    const changed = await changing();
    if (Exit.isFailure(changed)) {
      onFailed({ _tag: otherwise, why: failureOrNotReached(changed) });
    }
  };

  const actions: QueueActions = {
    busy,
    editing,
    requestOpen,
    sendNowDoes: (message) => sendNowDoesOf(message, { harness, record, stopAsked }),
    onSendNow: (id) => {
      onFailed(undefined);
      sendNow(id);
    },
    onEdit: (message) => {
      onFailed(undefined);
      beginEdit({
        id: message.id,
        unsent: { text: message.text, images: namedImages(message) },
      });
      field.current?.focus();
    },
    onCancelEdit: () => {
      onFailed(undefined);
      cancelEdit();
      field.current?.focus();
    },
    onRemove: (id) => void change(() => remove(id)),
    onMove: (id, to) => void change(() => move({ id, to })),
  };

  const whole: WholeQueue = {
    isBusy: wholeIsBusy,
    onClearAll: () => {
      field.current?.focus();
      void change(clearAll);
    },
    onResume: () => {
      field.current?.focus();
      void change(resume, "QueueNotResumed");
    },
  };

  const first = record?.queue.messages[0];
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (covered || first === undefined || !isSendFirstKey(event)) {
      return;
    }
    event.preventDefault();
    const canGo =
      first.id !== editing &&
      sendNowDoesOf(first, { harness, record, stopAsked }) !== "waitsForTheStop";
    if (canGo && !event.repeat) {
      actions.onSendNow(first.id);
    }
  });
  // oxlint-disable-next-line dm-bench/no-use-effect -- listens for the key wherever in the page the focus is
  useEffect(() => {
    globalThis.addEventListener("keydown", onKeyDown);
    return () => globalThis.removeEventListener("keydown", onKeyDown);
  }, []);

  return {
    actions,
    whole,
    editing,
    notices: notice === undefined ? [] : [noticeText(notice, record?.queue.held === true)],
    clearNotice: () => setNotice(undefined),
    saveEdit: () => void change(saveEdit),
  };
};
