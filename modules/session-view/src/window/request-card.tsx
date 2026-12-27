/**
 * A Harness Request that waits for the user's answer, drawn in the place of the message box as
 * variant A of the session view's prototype draws it: a card with a warm border, what the
 * Harness asks with the Harness's own words beside DM Bench's, how many more wait after it,
 * its answers at its foot, and Stop apart from them, since Stop ends the whole Turn where an
 * answer lets the Harness go on. A permission shows what the tool was asked in a block of
 * code, with Allow, and Deny with words; questions show every question with its options; a
 * plan shows itself as Markdown, with Approve, and Keep planning with words.
 */
import { text } from "@dm-bench/core/texts";
import { Allow, Approve, Deny, KeepPlanning, QuestionAnswers } from "@dm-bench/core/shapes";
import type {
  HarnessRequest,
  Permission,
  PlanApproval,
  Question,
  RequestAnswer,
  SessionItem,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import {
  ClipboardListIcon,
  HandIcon,
  MessageCircleQuestionIcon,
  SquareIcon,
} from "@dm-bench/ui/icons";
import { Input } from "@dm-bench/ui/input";
import { useState } from "react";
import type { ReactNode } from "react";

import { AnswerText } from "./answer-text.tsx";
import { answerOf, emptyDraft, QuestionFields } from "./question-card.tsx";
import type { QuestionDraft } from "./question-card.tsx";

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

// Words that say nothing are no words.
const wordsOf = (words: string): string | null => (words.trim().length === 0 ? null : words);

const WordsField = ({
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

/**
 * What every card has: its head with the subagent that asks and how many wait, what is asked,
 * and its answers beside Stop.
 */
const Frame = ({
  answers,
  busy,
  children,
  head,
  item,
  onStop,
  subagentTask,
  waiting,
}: Omit<RequestCardProps, "request" | "onAnswer"> & {
  /** The card's head: an icon and what is asked. */
  readonly head: ReactNode;
  /** The answers, beside Stop. */
  readonly answers: ReactNode;
  readonly children: ReactNode;
}) => (
  <section
    aria-label={text("session.request")}
    data-request={item.id}
    {...(item.subagent === null ? null : { "data-subagent": item.subagent.id })}
    className="flex flex-col gap-3 rounded-2xl border border-waiting/40 bg-card p-4 shadow-lg max-md:p-3"
  >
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
    {/* A long request scrolls, so that its answers and Stop stay in sight. */}
    <div className="-mx-1 flex max-h-[min(55vh,34rem)] min-h-0 flex-col gap-3 overflow-y-auto px-1 py-0.5">
      {children}
    </div>
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mr-auto text-muted-foreground"
        disabled={busy}
        onClick={onStop}
      >
        <SquareIcon aria-hidden className="size-3 fill-current" />
        {text("session.stop")}
      </Button>
      {answers}
    </div>
  </section>
);

// The head of a card: an icon in the warm colour and what is asked.
const Head = ({ icon, children }: { readonly icon: ReactNode; readonly children: string }) => (
  <h2 className="flex items-center gap-2 text-sm font-medium">
    <span aria-hidden className="text-waiting [&>svg]:size-4">
      {icon}
    </span>
    {children}
  </h2>
);

type CardProps<R> = Omit<RequestCardProps, "request"> & { readonly request: R };

/**
 * What the tool was asked, in a block of code. A permission that carries what the tool would
 * write or run as its detail shows that in the block, under what it was asked; a detail that
 * says no more than what was asked, as a command, is shown once.
 */
const PermissionPreview = ({
  asked,
  detail,
}: {
  readonly asked: string;
  readonly detail: string | null;
}) => (
  <div className="min-w-0 overflow-hidden rounded-lg bg-foreground/[0.05]">
    {detail === null ? null : (
      <p className="truncate border-b border-border px-3 py-1.5 font-mono text-xs text-muted-foreground">
        {asked}
      </p>
    )}
    <pre className="max-h-[28vh] overflow-auto px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
      {detail ?? asked}
    </pre>
  </div>
);

/** The card of a permission: the tool and what it was asked, Allow, Deny with words, Stop. */
const PermissionCard = ({ request: permission, onAnswer, ...props }: CardProps<Permission>) => {
  const [words, setWords] = useState("");
  return (
    <Frame
      {...props}
      head={
        <>
          <Head icon={<HandIcon />}>
            {text("session.request.permission", { tool: permission.tool })}
          </Head>
          {permission.reason === null ? null : (
            <p className="pl-6 text-[13px] text-pretty text-muted-foreground">
              {text("session.request.reason", { reason: permission.reason })}
            </p>
          )}
        </>
      }
      answers={
        <>
          <Button
            type="button"
            variant="outline"
            className="min-w-20"
            disabled={props.busy}
            onClick={() => onAnswer(new Deny({ words: wordsOf(words) }))}
          >
            {text("session.request.deny")}
          </Button>
          <Button
            type="button"
            className="min-w-20"
            disabled={props.busy}
            onClick={() => onAnswer(new Allow({}))}
          >
            {text("session.request.allow")}
          </Button>
        </>
      }
    >
      {permission.sentence === null ? null : (
        <p className="text-sm text-pretty">{permission.sentence}</p>
      )}
      <PermissionPreview
        asked={permission.asked}
        detail={permission.detail === permission.asked ? null : permission.detail}
      />
      {permission.blockedPath === null ? null : (
        <p className="text-[13px] text-muted-foreground">
          {text("session.request.blockedPath", { path: permission.blockedPath })}
        </p>
      )}
      <WordsField label={text("session.request.words")} words={words} onWords={setWords} />
    </Frame>
  );
};

/**
 * The card of a question request: every question it holds, and Send once every question has
 * an answer.
 */
const QuestionCard = ({ request: question, onAnswer, ...props }: CardProps<Question>) => {
  const [drafts, setDrafts] = useState<ReadonlyArray<QuestionDraft>>(() =>
    question.questions.map(() => emptyDraft),
  );
  const answers = question.questions.map((asked, index) =>
    answerOf(asked, drafts[index] ?? emptyDraft),
  );
  const givenAnswers = answers.flatMap((answer) => (answer === undefined ? [] : [answer]));
  return (
    <Frame
      {...props}
      head={
        <Head icon={<MessageCircleQuestionIcon />}>{text("session.request.answerQuestions")}</Head>
      }
      answers={
        <Button
          type="button"
          disabled={props.busy || givenAnswers.length !== question.questions.length}
          onClick={() => onAnswer(new QuestionAnswers({ answers: givenAnswers }))}
        >
          {text("session.request.sendAnswers")}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        {question.questions.map((asked, index) => (
          <QuestionFields
            key={asked.text}
            question={asked}
            group={`${props.item.id}-${index}`}
            number={index + 1}
            count={question.questions.length}
            draft={drafts[index] ?? emptyDraft}
            onDraft={(changed) =>
              setDrafts((all) => all.map((before, at) => (at === index ? changed : before)))
            }
          />
        ))}
      </div>
    </Frame>
  );
};

/** The card of a plan approval: the plan drawn as Markdown, Approve, Keep planning with words. */
const PlanCard = ({ request: approval, onAnswer, ...props }: CardProps<PlanApproval>) => {
  const [words, setWords] = useState("");
  return (
    <Frame
      {...props}
      head={<Head icon={<ClipboardListIcon />}>{text("session.request.approvePlan")}</Head>}
      answers={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={props.busy}
            onClick={() => onAnswer(new KeepPlanning({ words: wordsOf(words) }))}
          >
            {text("session.request.keepPlanning")}
          </Button>
          <Button
            type="button"
            className="min-w-20"
            disabled={props.busy}
            onClick={() => onAnswer(new Approve({}))}
          >
            {text("session.request.approve")}
          </Button>
        </>
      }
    >
      <div className="rounded-lg border bg-background/60 px-4 py-3">
        {approval.plan.trim().length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("session.request.noPlan")}</p>
        ) : (
          <AnswerText text={approval.plan} arriving={false} />
        )}
      </div>
      <WordsField label={text("session.request.planWords")} words={words} onWords={setWords} />
    </Frame>
  );
};

/** The card of the Harness Request, by its variant. */
export const RequestCard = ({ request, ...props }: RequestCardProps) => {
  switch (request._tag) {
    case "Permission":
      return <PermissionCard {...props} request={request} />;
    case "Question":
      return <QuestionCard {...props} request={request} />;
    case "PlanApproval":
      return <PlanCard {...props} request={request} />;
  }
};
