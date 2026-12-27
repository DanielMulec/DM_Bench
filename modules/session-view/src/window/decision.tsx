import { text } from "@dm-bench/core/texts";
import type { PlanApproval, Question } from "@dm-bench/core/shapes";
import { Badge } from "@dm-bench/ui/badge";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import { CheckIcon, ClipboardListIcon } from "@dm-bench/ui/icons";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { KeptItem } from "../client.ts";
import { AnswerText } from "./answer-text.tsx";
import { itemData } from "./item-data.ts";

const AnsweredChoice = ({
  chosen,
  about,
  children,
}: {
  readonly chosen: boolean;
  readonly about?: string;
  readonly children: string;
}) => (
  <span
    data-chosen={chosen || undefined}
    title={about}
    className={cn(
      "inline-flex max-w-full items-start gap-1 rounded-md border px-2 py-0.5 text-[13px]",
      chosen
        ? "border-foreground/25 bg-foreground/[0.06] text-foreground"
        : "border-dashed text-muted-foreground/80",
    )}
  >
    {chosen ? <CheckIcon aria-hidden className="mt-[3px] size-3 shrink-0 text-added" /> : null}
    {chosen ? <span className="sr-only">{text("session.request.picked")}</span> : null}
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </span>
);

const AnsweredQuestions = ({ question }: { readonly question: Question }) => (
  <dl className="flex flex-col gap-3 text-sm">
    {question.questions.map((asked, index) => {
      const given = question.answer?.answers[index];
      return (
        <div key={asked.text} className="min-w-0">
          <dt className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            <Badge>{asked.header}</Badge>
            <span className="text-pretty">{asked.text}</span>
          </dt>
          <dd className="mt-2 flex flex-wrap gap-1.5">
            {given?._tag === "OwnAnswer" ? (
              <AnsweredChoice chosen>{given.text}</AnsweredChoice>
            ) : (
              asked.options.map((option) => (
                <AnsweredChoice
                  key={option.label}
                  chosen={given?.labels.includes(option.label) ?? false}
                  about={option.description}
                >
                  {option.label}
                </AnsweredChoice>
              ))
            )}
          </dd>
        </div>
      );
    })}
  </dl>
);

const planAnswerText = (answer: PlanApproval["answer"]): string | null => {
  switch (answer?._tag) {
    case undefined:
      return null;
    case "Approve":
      return text("session.request.approved");
    case "KeepPlanning":
      return answer.words === null
        ? text("session.request.keptPlanning")
        : text("session.request.keptPlanningWith", { words: answer.words });
  }
};

const FoldedToReadableHeight = ({ children }: { readonly children: ReactNode }) => {
  const body = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState(false);
  const [taller, setTaller] = useState(false);
  // oxlint-disable-next-line dm-bench/no-use-effect -- measures the folded text's height through a ResizeObserver
  useEffect(() => {
    const element = body.current;
    if (element === null) {
      return undefined;
    }
    const measure = new ResizeObserver(() => {
      setTaller(element.scrollHeight > element.clientHeight + 1);
    });
    measure.observe(element);
    return () => measure.disconnect();
  }, []);
  return (
    <>
      <div
        ref={body}
        className={cn("relative px-4 py-3", !whole && "max-h-80 overflow-hidden")}
        onFocus={() => {
          if (taller) {
            setWhole(true);
          }
        }}
      >
        {children}
        {taller && !whole ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-card" />
        ) : null}
      </div>
      {taller || whole ? (
        <Button
          type="button"
          variant="ghost"
          aria-expanded={whole}
          className="h-9 w-full rounded-none border-t border-border text-muted-foreground"
          onClick={() => setWhole(!whole)}
        >
          {text(whole ? "session.plan.showLess" : "session.plan.showWhole")}
        </Button>
      ) : null}
    </>
  );
};

const AnsweredPlan = ({ approval }: { readonly approval: PlanApproval }) => {
  const answered = planAnswerText(approval.answer);
  return (
    <>
      <div className="flex h-10 items-center gap-2 border-b px-4 text-sm font-medium">
        <ClipboardListIcon aria-hidden className="size-4 text-muted-foreground" />
        {text("session.request.plan")}
      </div>
      <FoldedToReadableHeight>
        <AnswerText text={approval.plan} arriving={false} />
      </FoldedToReadableHeight>
      {answered === null ? null : (
        <p
          className={cn(
            "flex items-center gap-1.5 border-t px-4 py-2.5 text-[13px]",
            approval.answer?._tag === "Approve" ? "text-added" : "text-muted-foreground",
          )}
        >
          {approval.answer?._tag === "Approve" ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0" />
          ) : null}
          {answered}
        </p>
      )}
    </>
  );
};

/**
 * A question or a plan the user answered, as it stays in the conversation, as Variant A draws
 * it: each question with its header and the options it offered, the ones picked ticked, or
 * the user's own answer; or the plan drawn as Markdown, folded to a readable height until the
 * user opens it whole, with the answer given under it. Who asked is named where a subagent
 * did.
 */
export const DecisionView = ({ item, subagentTask }: KeptItem) => {
  if (item.content._tag !== "HarnessRequest" || item.content.request._tag === "Permission") {
    return null;
  }
  const { request } = item.content;
  return (
    <section
      {...itemData(item)}
      data-state={item.closing ?? "open"}
      aria-label={
        request._tag === "Question"
          ? text("session.request.questions", {
              headers: request.questions.map((question) => question.header).join(", "),
            })
          : text("session.request.plan")
      }
      className={cn(
        "my-2 overflow-hidden rounded-xl border bg-card",
        request._tag === "Question" && "p-3.5",
      )}
    >
      {subagentTask === null ? null : (
        <p
          className={cn(
            "text-xs font-medium text-muted-foreground",
            request._tag === "Question" ? "mb-3" : "px-4 pt-3",
          )}
        >
          {text("session.subagent", { task: subagentTask })}
        </p>
      )}
      {request._tag === "Question" ? (
        <AnsweredQuestions question={request} />
      ) : (
        <AnsweredPlan approval={request} />
      )}
    </section>
  );
};
