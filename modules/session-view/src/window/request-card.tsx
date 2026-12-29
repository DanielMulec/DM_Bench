import { text } from "@dm-bench/core/texts";
import { Allow, AllowForSession, Approve, Deny, KeepPlanning } from "@dm-bench/core/shapes";
import type { FileChange, Permission, PlanApproval } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { FileDiff } from "@dm-bench/ui/diff";
import { ClipboardListIcon, HandIcon } from "@dm-bench/ui/icons";
import { useState } from "react";

import { AnswerText } from "./answer-text.tsx";
import { QuestionCard } from "./question-card.tsx";
import { Frame, Head, WordsField, wordsOf } from "./request-frame.tsx";
import type { CardProps, RequestCardProps } from "./request-frame.tsx";

export type { RequestCardProps } from "./request-frame.tsx";

const changeLinesShownFolded = 10;

const ChangePreview = ({ change }: { readonly change: FileChange }) => (
  <FileDiff
    hunks={change.hunks}
    path={change.path}
    added={change.added}
    removed={change.removed}
    cut={change.cut}
    note={change.everyOccurrence ? text("session.diff.everyOccurrence") : undefined}
    lines={changeLinesShownFolded}
    showAll={(lines) => text("session.diff.showAll", { lines: String(lines) })}
    showLess={text("session.diff.showLess")}
  />
);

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
            className="min-w-20"
            disabled={props.busy}
            onClick={() => onAnswer(new Allow({}))}
          >
            {text("session.request.allow")}
          </Button>
          {permission.offersAllowForSession ? (
            <Button
              type="button"
              variant="outline"
              className="min-w-20"
              disabled={props.busy}
              onClick={() => onAnswer(new AllowForSession({}))}
            >
              {text("session.request.allowForSession")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-w-20"
            disabled={props.busy}
            onClick={() => onAnswer(new Deny({ words: wordsOf(words) }))}
          >
            {text("session.request.deny")}
          </Button>
        </>
      }
    >
      {permission.sentence === null ? null : (
        <p className="text-sm text-pretty">{permission.sentence}</p>
      )}
      {permission.change === null ? (
        <PermissionPreview
          asked={permission.asked}
          detail={permission.detail === permission.asked ? null : permission.detail}
        />
      ) : (
        <ChangePreview change={permission.change} />
      )}
      {permission.blockedPath === null ? null : (
        <p className="text-[13px] text-muted-foreground">
          {text("session.request.blockedPath", { path: permission.blockedPath })}
        </p>
      )}
      <WordsField label={text("session.request.words")} words={words} onWords={setWords} />
    </Frame>
  );
};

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
