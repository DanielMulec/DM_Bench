import { text } from "@dm-bench/core/texts";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import { ChevronRightIcon, ClockIcon, PauseIcon } from "@dm-bench/ui/icons";

import type { ShownQueue } from "../client.ts";
import { QueuedRow } from "./queue-row.tsx";
import type { QueueActions } from "./queue-row.tsx";

export interface WholeQueue {
  readonly isBusy: boolean;
  readonly onClearAll: () => void;
  readonly onResume: () => void;
}

const HeldControls = ({
  aRowIsBusy,
  whole: { isBusy, onClearAll, onResume },
}: {
  readonly aRowIsBusy: boolean;
  readonly whole: WholeQueue;
}) => (
  <span className="relative flex shrink-0 items-center gap-1">
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="text-muted-foreground"
      disabled={isBusy || aRowIsBusy}
      onClick={onClearAll}
    >
      {text("session.queue.clearAll")}
    </Button>
    <Button type="button" variant="outline" size="xs" disabled={isBusy} onClick={onResume}>
      {text("session.queue.resume")}
    </Button>
  </span>
);

/**
 * The Session's Queued Messages, docked right above the message box while one waits or is being
 * saved, in the order the Host takes them. The head of a held queue offers what is done with all of it.
 */
export const QueueDock = ({
  actions,
  whole,
  queue: { held, messages },
  open,
  onOpen,
  under,
}: {
  readonly actions: QueueActions;
  readonly whole: WholeQueue;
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
      <div className="relative flex min-h-10 items-center gap-2.5 px-3.5 text-[13px]">
        <Button
          type="button"
          variant="ghost"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
          className={cn(
            "h-auto min-w-0 flex-1 justify-start gap-2.5 rounded-none border-0 p-0 text-left text-[13px] font-normal",
            "after:absolute after:inset-0 hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent",
            "focus-visible:ring-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 active:not-aria-[haspopup]:translate-y-0",
            under ? null : "after:rounded-t-xl",
          )}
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
        </Button>
        {held ? (
          <HeldControls
            aRowIsBusy={messages.some(({ id, saving }) => saving || actions.busy.has(id))}
            whole={whole}
          />
        ) : null}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open ? "rotate-90" : "-rotate-90",
          )}
        />
      </div>
      {open ? (
        <ul className="max-h-[30dvh] overflow-y-auto pb-1.5">
          {messages.map((message, place) => (
            <QueuedRow
              key={message.id}
              actions={actions}
              last={messages[place + 1]?.saved !== true}
              message={message}
              place={place}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
};
