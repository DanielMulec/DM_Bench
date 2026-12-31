import { text } from "@dm-bench/core/texts";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import type { QueuedMessageId, QueueMove } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ImageIcon,
  PencilIcon,
  Trash2Icon,
} from "@dm-bench/ui/icons";
import { Spinner } from "@dm-bench/ui/spinner";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";

import type { SendNowDoes, ShownQueued } from "../client.ts";

/** What the user can do with a Queued Message in its row. */
export interface QueueActions {
  /** The messages an action is under way on, on which no other begins. */
  readonly busy: Pick<ReadonlySet<QueuedMessageId>, "has">;
  /** The message being edited in the message box, or null. */
  readonly editing: QueuedMessageId | null;
  /** Whether a request card stands in the message box's place, where no edit fits. */
  readonly requestOpen: boolean;
  readonly sendNowDoes: (message: ShownQueued) => SendNowDoes;
  readonly onSendNow: (message: QueuedMessageId) => void;
  readonly onEdit: (message: ShownQueued) => void;
  readonly onCancelEdit: () => void;
  readonly onRemove: (message: QueuedMessageId) => void;
  readonly onMove: (message: QueuedMessageId, to: QueueMove) => void;
}

const countOfImages = (count: number): string =>
  count === 1
    ? text("session.queue.oneImage")
    : text("session.queue.images", { count: String(count) });

// `scrollWidth` is a whole number of pixels, which misses a line cut by less
// (https://www.w3.org/TR/cssom-view-1/#dom-element-scrollwidth).
const isCut = (line: HTMLElement): boolean => {
  const written = line.ownerDocument.createRange();
  written.selectNodeContents(line);
  return written.getBoundingClientRect().width > line.getBoundingClientRect().width;
};

const useCutLine = () => {
  const [cut, setCut] = useState(false);
  const line = useCallback((drawn: HTMLElement | null) => {
    if (drawn === null) {
      return undefined;
    }
    const measured = new ResizeObserver(() => setCut(isCut(drawn)));
    measured.observe(drawn);
    return () => measured.disconnect();
  }, []);
  return { cut, line };
};

const intoView = (row: HTMLElement | null) => {
  row?.scrollIntoView({ block: "nearest" });
};

const firstLineWithWords = (written: string): string =>
  written.split("\n").find((line) => line.trim() !== "") ?? "";

const Written = ({
  id,
  line,
  open,
  written,
}: {
  readonly id: string;
  readonly line: (drawn: HTMLElement | null) => (() => void) | undefined;
  readonly open: boolean;
  readonly written: string;
}) => {
  const mono = startsWithSlashCommand(written) && "font-mono";
  return open ? (
    <p id={id} className={cn("max-h-60 overflow-y-auto wrap-anywhere whitespace-pre-wrap", mono)}>
      {written}
    </p>
  ) : (
    <p ref={line} className={cn("overflow-hidden text-ellipsis whitespace-pre", mono)}>
      {firstLineWithWords(written)}
    </p>
  );
};

const ImageCount = ({ count }: { readonly count: number }) =>
  count === 0 ? null : (
    <span
      role="img"
      aria-label={countOfImages(count)}
      title={countOfImages(count)}
      className="flex h-6 shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"
    >
      <ImageIcon aria-hidden className="size-3.5" />
      {count}
    </span>
  );

const ShowWhole = ({
  controls,
  open,
  onOpen,
}: {
  readonly controls: string;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}) => {
  const label = text(open ? "session.queue.showLess" : "session.queue.showWhole");
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="text-muted-foreground"
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={() => onOpen(!open)}
    >
      <ChevronDownIcon
        aria-hidden
        className={cn("transition-transform duration-150", open && "rotate-180")}
      />
    </Button>
  );
};

const rowControl =
  "text-muted-foreground data-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted-foreground aria-disabled:active:translate-y-0";

const RowTool = ({
  Icon,
  disabled,
  label,
  onClick,
  title = label,
}: {
  readonly Icon: ComponentType<{ readonly "aria-hidden": true }>;
  readonly disabled: boolean;
  readonly label: string;
  readonly onClick: () => void;
  readonly title?: string;
}) => (
  <Button
    type="button"
    variant="ghost"
    size="icon-xs"
    className={rowControl}
    aria-label={label}
    title={title}
    disabled={disabled}
    focusableWhenDisabled
    onClick={onClick}
  >
    <Icon aria-hidden />
  </Button>
);

const MoveTools = ({
  busy,
  first,
  last,
  onMove,
  place,
}: {
  readonly busy: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly onMove: (to: QueueMove) => void;
  readonly place: number;
}) => {
  const tools = useRef<HTMLSpanElement>(null);
  const moved = useRef<QueueMove | null>(null);
  // oxlint-disable-next-line dm-bench/no-use-effect -- hands the focus back to the moved row's control in the DOM
  useEffect(() => {
    const to = moved.current;
    moved.current = null;
    if (to !== null) {
      tools.current?.querySelector<HTMLElement>(`[data-move="${to}"] button`)?.focus();
    }
  }, [place]);
  const tool = (to: QueueMove, atTheEnd: boolean) => (
    <span data-move={to} className="flex">
      <RowTool
        Icon={to === "up" ? ArrowUpIcon : ArrowDownIcon}
        label={text(to === "up" ? "session.queue.moveUp" : "session.queue.moveDown")}
        disabled={busy || atTheEnd}
        onClick={() => {
          moved.current = to;
          onMove(to);
        }}
      />
    </span>
  );
  return (
    <span ref={tools} className="flex">
      {tool("up", first)}
      {tool("down", last)}
    </span>
  );
};

const EditTools = ({
  actions,
  busy,
  last,
  message,
  place,
}: {
  readonly actions: QueueActions;
  readonly busy: boolean;
  readonly last: boolean;
  readonly message: ShownQueued;
  readonly place: number;
}) => {
  const { editing, onEdit, onMove, onRemove, requestOpen } = actions;
  const whyNotNow = requestOpen
    ? text("session.queue.edit.answerFirst")
    : editing === null
      ? undefined
      : text("session.queue.edit.oneAtATime");
  return (
    <span
      className={cn(
        "pointer-events-none absolute top-0 right-full flex h-6 items-center bg-panel opacity-0 transition-opacity duration-150",
        "before:absolute before:inset-y-0 before:right-full before:w-8 before:bg-linear-to-l before:from-panel before:to-transparent",
        "group-hover/queued:pointer-events-auto group-hover/queued:opacity-100",
        "group-has-[:focus-visible]/queued:pointer-events-auto group-has-[:focus-visible]/queued:opacity-100",
      )}
    >
      <RowTool
        Icon={PencilIcon}
        label={text("session.queue.edit")}
        title={whyNotNow ?? text("session.queue.edit")}
        disabled={busy || whyNotNow !== undefined}
        onClick={() => onEdit(message)}
      />
      <RowTool
        Icon={Trash2Icon}
        label={text("session.queue.remove")}
        disabled={busy}
        onClick={() => onRemove(message.id)}
      />
      <MoveTools
        busy={busy}
        first={place === 0}
        last={last}
        place={place}
        onMove={(to) => onMove(message.id, to)}
      />
    </span>
  );
};

const SendNow = ({
  busy,
  does,
  first,
  onClick,
}: {
  readonly busy: boolean;
  readonly does: SendNowDoes;
  readonly first: boolean;
  readonly onClick: () => void;
}) => {
  const what = text(`session.queue.sendNow.${does}`);
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className={rowControl}
      title={first ? text("session.queue.sendNow.byKey", { does: what }) : what}
      disabled={busy || does === "waitsForTheStop"}
      focusableWhenDisabled
      onClick={onClick}
    >
      {text("session.queue.sendNow")}
    </Button>
  );
};

const Aside = ({ children }: { readonly children: ReactNode }) => (
  <span className="flex h-6 shrink-0 items-center gap-1.5 pl-2 text-xs text-muted-foreground last:pr-2">
    {children}
  </span>
);

interface RowProps {
  readonly actions: QueueActions;
  /** Whether no message that the Host holds stands behind it. */
  readonly last: boolean;
  readonly message: ShownQueued;
  /** Its place in the list, counted from 0. */
  readonly place: number;
}

const BesideTheEdit = ({
  busy,
  onCancel,
}: {
  readonly busy: boolean;
  readonly onCancel: () => void;
}) => (
  <>
    <Aside>{text("session.queue.editing")}</Aside>
    <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={onCancel}>
      {text("session.queue.cancelEdit")}
    </Button>
  </>
);

const RowEnd = ({
  actions,
  children,
  last,
  message,
  place,
}: RowProps & { readonly children: ReactNode }) => {
  const editing = actions.editing === message.id;
  const offersActions = message.saved && !editing;
  const busy = actions.busy.has(message.id);
  return (
    <div className="relative flex shrink-0 items-start gap-1.5">
      {offersActions ? (
        <EditTools actions={actions} busy={busy} last={last} message={message} place={place} />
      ) : null}
      {children}
      {message.saving ? (
        <Aside>
          <Spinner className="size-3" />
          {text("session.queue.saving")}
        </Aside>
      ) : null}
      {editing ? <BesideTheEdit busy={busy} onCancel={actions.onCancelEdit} /> : null}
      {offersActions ? (
        <SendNow
          busy={busy}
          does={actions.sendNowDoes(message)}
          first={place === 0}
          onClick={() => actions.onSendNow(message.id)}
        />
      ) : null}
    </div>
  );
};

const stateOf = ({ id, saving }: ShownQueued, edited: QueuedMessageId | null) => {
  if (saving) {
    return "saving";
  }
  return id === edited ? "editing" : "waiting";
};

export const QueuedRow = (row: RowProps) => {
  const { actions, message } = row;
  const [open, setOpen] = useState(false);
  const { cut, line } = useCutLine();
  const id = useId();
  const { text: written } = message;
  const imagesAlone = written.trim() === "";
  const moreToShow = !imagesAlone && (cut || firstLineWithWords(written) !== written);
  return (
    <li
      ref={message.saving ? intoView : undefined}
      data-queued={message.id}
      data-state={stateOf(message, actions.editing)}
      className="group/queued flex min-h-9 items-start gap-2.5 px-3.5 py-1.5 text-[13px] data-[state=editing]:bg-muted"
    >
      <div
        className={cn(
          "flex min-h-6 min-w-0 flex-1 flex-col justify-center gap-0.5 group-data-[state=saving]/queued:opacity-70",
          open && "pr-26",
        )}
      >
        {imagesAlone ? (
          <p className="truncate text-muted-foreground">{countOfImages(message.images.length)}</p>
        ) : (
          <Written id={id} line={line} open={open} written={written} />
        )}
        {message.waitsForBackgroundTasks ? (
          <p className="text-xs text-pretty text-muted-foreground">
            {text("session.queue.waitsForBackgroundTasks")}
          </p>
        ) : null}
      </div>
      <RowEnd {...row}>
        <ImageCount count={imagesAlone ? 0 : message.images.length} />
        {moreToShow ? <ShowWhole controls={id} open={open} onOpen={setOpen} /> : null}
      </RowEnd>
    </li>
  );
};
