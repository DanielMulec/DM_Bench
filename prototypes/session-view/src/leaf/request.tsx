import { CheckIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire"
import { cn } from "@/lib/utils"
import { playRecordedAnswer } from "@/session/replay"
import type { HarnessRequest } from "@/session/types"

import { Diff, LineCounts } from "./diff"

/** What the Harness wants to do: the command, or the change to the file. */
export function RequestDetail({ request, lines = 10 }: { request: HarnessRequest; lines?: number }) {
  if (request.request !== "permission") return null
  if (request.hunks?.length) {
    const count = request.hunks.flatMap((hunk) => hunk.lines)
    return (
      <div className="min-w-0 overflow-hidden rounded-lg border bg-background/60">
        <div className="flex items-center gap-2 border-b px-3 py-1.5 font-mono text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{request.detail}</span>
          <LineCounts className="ml-auto" added={count.filter((line) => line.sign === "+").length} removed={count.filter((line) => line.sign === "-").length} />
        </div>
        <Diff hunks={request.hunks} path={request.detail} lines={lines} className="max-h-[34dvh] overflow-y-auto" />
      </div>
    )
  }
  return (
    <pre className="max-h-[24dvh] overflow-auto rounded-lg bg-foreground/[0.05] px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere [scrollbar-width:thin]">
      {request.detail}
    </pre>
  )
}

/** The answers offered for a permission or a plan. In the live replay each of them plays the recorded answer. */
export function RequestAnswers({ request, className, size = "sm" }: { request: HarnessRequest; className?: string; size?: "sm" | "default" }) {
  const [main, ...rest] = request.offered
  const no = rest.at(-1)
  const always = rest.slice(0, -1)
  const answer = () => playRecordedAnswer(request.about)
  return (
    <div className={cn("flex flex-wrap items-center justify-end gap-2", className)}>
      {always.map((choice) => (
        <Button key={choice} variant="ghost" size={size} className="mr-auto min-h-9 px-2 text-muted-foreground max-sm:order-last max-sm:mr-0 max-sm:w-full" onClick={answer}>
          {choice}
        </Button>
      ))}
      <Button variant="outline" size={size} className="min-h-9 px-4 max-sm:flex-1" onClick={answer}>
        {no}
      </Button>
      <Button size={size} className="min-h-9 px-4 max-sm:flex-1" onClick={answer}>
        {main}
      </Button>
    </div>
  )
}

/** The questions of a Harness, one at a time. */
export function RequestQuestions({ request }: { request: HarnessRequest }) {
  const questions = request.questions ?? []
  const items = questions.map((question) => ({
    name: question.header,
    title: question.question,
    required: true,
    multiple: question.multiSelect,
    choices: question.options.map((option) => ({ value: option.label, label: option.label })),
  }))
  return (
    <Questionnaire
      items={items}
      defaultItem={items[0]?.name}
      className="gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        playRecordedAnswer(request.about)
      }}
    >
      {questions.length > 1 && <QuestionnaireProgress />}
      {questions.map((question) => (
        <QuestionnaireItem key={question.header} name={question.header} multiple={question.multiSelect} required className="gap-3">
          <QuestionnaireTitle className="mb-3! text-sm">{question.question}</QuestionnaireTitle>
          <QuestionnaireChoices className="max-h-[38dvh] gap-1.5 overflow-y-auto [scrollbar-width:thin]">
            {question.options.map((option) => (
              <QuestionnaireChoice key={option.label} value={option.label} className="py-2">
                <span className="block font-medium">{option.label}</span>
                {option.description && <span className="block text-[13px] text-muted-foreground">{option.description}</span>}
              </QuestionnaireChoice>
            ))}
          </QuestionnaireChoices>
        </QuestionnaireItem>
      ))}
      <QuestionnaireActions>
        <QuestionnairePrevious />
        <QuestionnaireNext>Next</QuestionnaireNext>
        <QuestionnaireSubmit>Send answers</QuestionnaireSubmit>
      </QuestionnaireActions>
    </Questionnaire>
  )
}

/** The answer that was given, with the other answers that were on offer. */
export function AnsweredQuestions({ request }: { request: HarnessRequest }) {
  return (
    <dl className="flex flex-col gap-3 text-sm">
      {request.questions?.map((question) => {
        const answer = request.answer?.answers?.[question.question] ?? ""
        return (
          <div key={question.header} className="min-w-0">
            <dt className="text-muted-foreground">{question.question}</dt>
            <dd className="mt-1.5 flex flex-wrap gap-1.5">
              {question.options.map((option) => {
                const chosen = answer.split(", ").includes(option.label) || answer === option.label
                return (
                  <span
                    key={option.label}
                    title={option.description}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[13px]",
                      chosen ? "border-foreground/30 bg-foreground/[0.07]" : "border-dashed text-muted-foreground/70"
                    )}
                  >
                    {chosen && <CheckIcon className="size-3 text-added" />}
                    {option.label}
                  </span>
                )
              })}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
