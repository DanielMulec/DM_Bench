/**
 * What every card of a Harness Request has, as variant A of the session view's prototype draws
 * it: a card with a warm border, the subagent that asks and how many more wait after it at
 * its head, what is asked, which scrolls when long, and its answers at its foot, with Stop
 * apart from them, since Stop ends the whole Turn where an answer lets the Harness go on.
 */
import { text } from "@dm-bench/core/texts";
import type { HarnessRequest, RequestAnswer, SessionItem } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { SquareIcon } from "@dm-bench/ui/icons";
import { Input } from "@dm-bench/ui/input";
import type { ReactNode } from "react";

export interface RequestCardProps {
  readonly item: SessionItem;
  readonly request: HarnessRequest["request"];
  /** What the subagent that asks was asked to do, or null when the main agent asks. */
  readonly subagentTask: string | null;
  /** How many requests wait for the user's answer, this one first. */
  readonly waiting: number;
  /** Whether an answer or a stop is on its way, so that the card takes no second one. */
  readonly busy: boolean;
  readonly onAnswer: (answer: RequestAnswer) => void;
  readonly onStop: () => void;
}

/** The props of the card of one variant of a Harness Request. */
export type CardProps<R> = Omit<RequestCardProps, "request"> & { readonly request: R };

/** Words that say nothing are no words. */
export const wordsOf = (words: string): string | null => (words.trim().length === 0 ? null : words);

/** A field for the user's words that go with an answer. */
export const WordsField = ({
  label,
  words,
  onWords,
}: {
  readonly label: string;
  readonly words: string;
  readonly onWords: (words: string) => void;
}) => (
  <Input
    aria-label={label}
    placeholder={label}
    value={words}
    onChange={(event) => onWords(event.target.value)}
  />
);

/** The head of a card: an icon in the warm colour and what is asked. */
export const Head = ({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: string;
}) => (
  <h2 className="flex items-center gap-2 text-sm font-medium">
    <span aria-hidden className="text-waiting [&>svg]:size-4">
      {icon}
    </span>
    {children}
  </h2>
);

/**
 * The card: its head with the subagent that asks and how many wait, what is asked, and its
 * answers beside Stop. A card without a head of its own, and with nothing else to show there,
 * starts with what is asked.
 */
export const Frame = ({
  answers,
  besideStop,
  busy,
  children,
  head,
  item,
  onStop,
  subagentTask,
  waiting,
}: Omit<RequestCardProps, "request" | "onAnswer"> & {
  /** The card's head: an icon and what is asked; none for a card whose content says it. */
  readonly head?: ReactNode;
  /** The answers, apart from Stop. */
  readonly answers: ReactNode;
  /** What stands beside Stop, before the answers: going back, on a card of several steps. */
  readonly besideStop?: ReactNode;
  readonly children: ReactNode;
}) => (
  <section
    aria-label={text("session.request")}
    data-request={item.id}
    {...(item.subagent === null ? null : { "data-subagent": item.subagent.id })}
    className="flex flex-col gap-3 rounded-2xl border border-waiting/40 bg-card p-4 shadow-lg max-md:p-3"
  >
    {head === undefined && subagentTask === null && waiting <= 1 ? null : (
      <div className="flex items-start gap-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {subagentTask === null ? null : (
            <p className="text-xs font-medium text-muted-foreground">
              {text("session.subagent", { task: subagentTask })}
            </p>
          )}
          {head}
        </div>
        {waiting > 1 ? (
          <span className="shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">
            {text("session.request.position", { position: "1", count: String(waiting) })}
          </span>
        ) : null}
      </div>
    )}
    {/* A long request scrolls, so that its answers and Stop stay in sight. */}
    <div className="-mx-1 flex max-h-[min(55vh,34rem)] min-h-0 flex-col gap-3 overflow-y-auto px-1 py-0.5">
      {children}
    </div>
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-muted-foreground"
        disabled={busy}
        onClick={onStop}
      >
        <SquareIcon aria-hidden className="size-3 fill-current" />
        {text("session.stop")}
      </Button>
      {besideStop}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{answers}</div>
    </div>
  </section>
);
