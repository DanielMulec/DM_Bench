import { text } from "@dm-bench/core/texts";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ImageIcon,
  PauseIcon,
} from "@dm-bench/ui/icons";
import { Spinner } from "@dm-bench/ui/spinner";
import { useCallback, useId, useState } from "react";

import type { ShownQueue, ShownQueued } from "../client.ts";

const countOfImages = (count: number): string =>
  count === 1
    ? text("session.queue.oneImage")
    : text("session.queue.images", { count: String(count) });

const useCutLine = () => {
  const [cut, setCut] = useState(false);
  const line = useCallback((drawn: HTMLElement | null) => {
    if (drawn === null) {
      return undefined;
    }
    const measured = new ResizeObserver(() => setCut(drawn.scrollWidth > drawn.clientWidth));
    measured.observe(drawn);
    return () => measured.disconnect();
  }, []);
  return { cut, line };
};

const intoView = (row: HTMLElement | null) => {
  row?.scrollIntoView({ block: "nearest" });
};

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
    <p ref={line} className={cn("truncate", mono)}>
      {written.split("\n")[0]}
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
      className="-mr-1.5 text-muted-foreground"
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

const QueuedRow = ({ message }: { readonly message: ShownQueued }) => {
  const [open, setOpen] = useState(false);
  const { cut, line } = useCutLine();
  const id = useId();
  const written = message.text.trim();
  const imagesAlone = written === "";
  return (
    <li
      ref={message.saving ? intoView : undefined}
      data-queued={message.id}
      data-state={message.saving ? "saving" : "waiting"}
      className="group/queued flex min-h-9 items-start gap-2.5 px-3.5 py-1.5 text-[13px]"
    >
      <div className="flex min-h-6 min-w-0 flex-1 flex-col justify-center gap-0.5 group-data-[state=saving]/queued:opacity-70">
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
      <ImageCount count={imagesAlone ? 0 : message.images.length} />
      {message.saving ? (
        <span className="flex h-6 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner className="size-3" />
          {text("session.queue.saving")}
        </span>
      ) : null}
      {cut || written.includes("\n") ? (
        <ShowWhole controls={id} open={open} onOpen={setOpen} />
      ) : null}
    </li>
  );
};

/**
 * The Session's Queued Messages, docked right above the message box while one waits or is being
 * saved, in the order the Host takes them.
 */
export const QueueDock = ({
  queue: { held, messages },
  open,
  onOpen,
  under,
}: {
  readonly queue: ShownQueue;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  /** Whether it stands under another line of the dock. */
  readonly under: boolean;
}) => {
  if (messages.length === 0) {
    return null;
  }
  const Icon = held ? PauseIcon : ClockIcon;
  return (
    <section
      aria-label={text("session.queue")}
      data-queue-dock={open ? "open" : "folded"}
      className={cn("mx-3 border border-b-0 bg-panel max-md:mx-2", under ? null : "rounded-t-xl")}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className="flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-[13px]"
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {text(held ? "session.queue.paused" : "session.queue.queued")}
        </span>
        {open ? null : (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {text("session.queue.waiting", { count: String(messages.length) })}
          </span>
        )}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open ? "rotate-90" : "-rotate-90",
          )}
        />
      </button>
      {open ? (
        <ul className="max-h-[30dvh] overflow-y-auto pb-1.5">
          {messages.map((message) => (
            <QueuedRow key={message.id} message={message} />
          ))}
        </ul>
      ) : null}
    </section>
  );
};
