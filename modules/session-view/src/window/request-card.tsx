/**
 * A Harness Request that waits for the user's answer, drawn in the place of the message box:
 * what the Harness asks, with the Harness's own words beside DM Bench's, its answers, and
 * Stop, which ends the whole Turn. Each variant has its card: a permission with Allow and Deny
 * with words, questions with their options and an own answer for each, and a plan drawn as
 * Markdown with Approve and Keep planning with words.
 */
import { text } from "@dm-bench/core/texts";
import {
  Allow,
  Approve,
  Deny,
  KeepPlanning,
  OwnAnswer,
  PickedOptions,
  QuestionAnswers,
} from "@dm-bench/core/shapes";
import type {
  AskedQuestion,
  HarnessRequest,
  Permission,
  PlanApproval,
  Question,
  QuestionAnswer,
  RequestAnswer,
  SessionItem,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { useState } from "react";
import type { ReactNode } from "react";

import { AnswerText } from "./answer-text.tsx";

export interface RequestCardProps {
  readonly item: SessionItem;
  readonly request: HarnessRequest["request"];
  /** What the subagent that asks was asked to do, or null when the main agent asks. */
  readonly subagentTask: string | null;
  /** Whether an answer or a stop is on its way, so that the card takes no second one. */
  readonly busy: boolean;
  readonly onAnswer: (answer: RequestAnswer) => void;
  readonly onStop: () => void;
}

// Words that say nothing are no words.
const wordsOf = (words: string): string | null => (words.trim().length === 0 ? null : words);

const wordsField = (label: string, words: string, setWords: (words: string) => void) => (
  <input
    aria-label={label}
    placeholder={label}
    value={words}
    onChange={(event) => setWords(event.target.value)}
    className="rounded-md border border-border bg-transparent px-2 py-1 text-sm outline-none"
  />
);

/** What every card has: the subagent that asks, what is asked, and its answers beside Stop. */
const Frame = ({
  answers,
  busy,
  children,
  item,
  onStop,
  subagentTask,
}: {
  readonly item: SessionItem;
  readonly subagentTask: string | null;
  readonly busy: boolean;
  readonly onStop: () => void;
  /** The answers, beside Stop. */
  readonly answers: ReactNode;
  readonly children: ReactNode;
}) => (
  <section
    aria-label={text("session.request")}
    data-request={item.id}
    {...(item.subagent === null ? null : { "data-subagent": item.subagent.id })}
    className="flex flex-col gap-2 rounded-xl border border-border p-3"
  >
    {subagentTask === null ? null : (
      <p className="text-xs font-medium text-muted-foreground">
        {text("session.subagent", { task: subagentTask })}
      </p>
    )}
    {/* A long request scrolls, so that its answers and Stop stay in sight. */}
    <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">{children}</div>
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={onStop}>
        {text("session.stop")}
      </Button>
      {answers}
    </div>
  </section>
);

type CardProps<R> = Omit<RequestCardProps, "request"> & { readonly request: R };

/** The card of a permission: the tool and what it was asked, Allow, Deny with words, Stop. */
const PermissionCard = ({ request: permission, ...props }: CardProps<Permission>) => {
  const [words, setWords] = useState("");
  return (
    <Frame
      {...props}
      answers={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={props.busy}
            onClick={() => props.onAnswer(new Deny({ words: wordsOf(words) }))}
          >
            {text("session.request.deny")}
          </Button>
          <Button type="button" disabled={props.busy} onClick={() => props.onAnswer(new Allow({}))}>
            {text("session.request.allow")}
          </Button>
        </>
      }
    >
      <h2 className="text-sm font-medium">
        {text("session.request.permission", { tool: permission.tool })}
      </h2>
      <p className="font-mono text-xs break-all whitespace-pre-wrap">{permission.asked}</p>
      {permission.sentence === null ? null : <p className="text-sm">{permission.sentence}</p>}
      {permission.reason === null ? null : (
        <p className="text-sm text-muted-foreground">
          {text("session.request.reason", { reason: permission.reason })}
        </p>
      )}
      {permission.blockedPath === null ? null : (
        <p className="text-sm text-muted-foreground">
          {text("session.request.blockedPath", { path: permission.blockedPath })}
        </p>
      )}
      {wordsField(text("session.request.words"), words, setWords)}
    </Frame>
  );
};

/** What the user has given a question so far: the options picked, and own words. */
interface QuestionDraft {
  readonly picked: ReadonlyArray<string>;
  readonly own: string;
}

const emptyDraft: QuestionDraft = { picked: [], own: "" };

// The answer to one question, once it has one: the user's own words when there are any, else
// the options picked, in the order the question offers them.
const answerOf = (question: AskedQuestion, draft: QuestionDraft): QuestionAnswer | undefined => {
  if (draft.own.trim().length > 0) {
    return new OwnAnswer({ text: draft.own });
  }
  const labels = question.options
    .map((option) => option.label)
    .filter((label) => draft.picked.includes(label));
  return labels.length === 0 ? undefined : new PickedOptions({ labels });
};

// Picking an option: one only, unless the question allows several, where a second click takes
// it back. Own words give way to it.
const picking = (question: AskedQuestion, draft: QuestionDraft, label: string): QuestionDraft => {
  if (!question.multiSelect) {
    return { picked: [label], own: "" };
  }
  return {
    picked: draft.picked.includes(label)
      ? draft.picked.filter((picked) => picked !== label)
      : [...draft.picked, label],
    own: "",
  };
};

/** One question: its header and text, its options with their descriptions, an own answer. */
const QuestionFields = ({
  draft,
  group,
  onDraft,
  question,
}: {
  readonly question: AskedQuestion;
  /** The name of the question's options as one group, unique in the page. */
  readonly group: string;
  readonly draft: QuestionDraft;
  readonly onDraft: (draft: QuestionDraft) => void;
}) => (
  <fieldset className="flex flex-col gap-1.5">
    <legend className="mb-1 text-sm font-medium">
      <span className="mr-1.5 rounded bg-muted px-1.5 py-0.5 text-xs">{question.header}</span>
      {question.text}
    </legend>
    {question.multiSelect ? (
      <p className="text-xs text-muted-foreground">{text("session.request.severalAllowed")}</p>
    ) : null}
    {question.options.map((option, index) => (
      <label key={option.label} className="flex items-start gap-2 text-sm">
        <input
          type={question.multiSelect ? "checkbox" : "radio"}
          name={group}
          aria-labelledby={`${group}-${index}`}
          aria-describedby={`${group}-${index}-description`}
          className="mt-1"
          checked={draft.picked.includes(option.label) && draft.own.trim().length === 0}
          onChange={() => onDraft(picking(question, draft, option.label))}
        />
        <span className="flex flex-col">
          <span id={`${group}-${index}`}>{option.label}</span>
          <span id={`${group}-${index}-description`} className="text-xs text-muted-foreground">
            {option.description}
          </span>
        </span>
      </label>
    ))}
    <input
      aria-label={text("session.request.ownAnswer", { question: question.text })}
      placeholder={text("session.request.ownAnswerPlaceholder")}
      value={draft.own}
      onChange={(event) => onDraft({ picked: [], own: event.target.value })}
      className="rounded-md border border-border bg-transparent px-2 py-1 text-sm outline-none"
    />
  </fieldset>
);

/**
 * The card of a question request: every question it holds, and Send once every question has
 * an answer.
 */
const QuestionCard = ({ request: question, ...props }: CardProps<Question>) => {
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
      answers={
        <Button
          type="button"
          disabled={props.busy || givenAnswers.length !== question.questions.length}
          onClick={() => props.onAnswer(new QuestionAnswers({ answers: givenAnswers }))}
        >
          {text("session.request.sendAnswers")}
        </Button>
      }
    >
      <h2 className="text-sm font-medium">{text("session.request.answerQuestions")}</h2>
      {question.questions.map((asked, index) => (
        <QuestionFields
          key={asked.text}
          question={asked}
          group={`${props.item.id}-${index}`}
          draft={drafts[index] ?? emptyDraft}
          onDraft={(changed) =>
            setDrafts((all) => all.map((before, at) => (at === index ? changed : before)))
          }
        />
      ))}
    </Frame>
  );
};

/** The card of a plan approval: the plan drawn as Markdown, Approve, Keep planning with words. */
const PlanCard = ({ request: approval, ...props }: CardProps<PlanApproval>) => {
  const [words, setWords] = useState("");
  return (
    <Frame
      {...props}
      answers={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={props.busy}
            onClick={() => props.onAnswer(new KeepPlanning({ words: wordsOf(words) }))}
          >
            {text("session.request.keepPlanning")}
          </Button>
          <Button
            type="button"
            disabled={props.busy}
            onClick={() => props.onAnswer(new Approve({}))}
          >
            {text("session.request.approve")}
          </Button>
        </>
      }
    >
      <h2 className="text-sm font-medium">{text("session.request.approvePlan")}</h2>
      <div className="max-h-96 overflow-auto rounded-md border border-border px-3 py-2">
        {approval.plan.trim().length === 0 ? (
          <p className="text-sm text-muted-foreground">{text("session.request.noPlan")}</p>
        ) : (
          <AnswerText text={approval.plan} arriving={false} />
        )}
      </div>
      {wordsField(text("session.request.planWords"), words, setWords)}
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
