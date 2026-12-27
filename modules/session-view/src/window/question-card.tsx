import { text } from "@dm-bench/core/texts";
import { OwnAnswer, PickedOptions, QuestionAnswers } from "@dm-bench/core/shapes";
import type { AskedQuestion, Question, QuestionAnswer } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ChoiceCheckbox, ChoiceRadio, ChoiceRadioGroup } from "@dm-bench/ui/choice";
import { Input } from "@dm-bench/ui/input";
import { useState } from "react";

import { Frame } from "./request-frame.tsx";
import type { CardProps } from "./request-frame.tsx";

/** What the user has given a question so far: the options picked, and own words. */
interface QuestionDraft {
  readonly picked: ReadonlyArray<string>;
  readonly own: string;
}

const emptyDraft: QuestionDraft = { picked: [], own: "" };

const answerOfDraft = (
  question: AskedQuestion,
  draft: QuestionDraft,
): QuestionAnswer | undefined => {
  if (draft.own.trim().length > 0) {
    return new OwnAnswer({ text: draft.own });
  }
  const labels = question.options
    .map((option) => option.label)
    .filter((label) => draft.picked.includes(label));
  return labels.length === 0 ? undefined : new PickedOptions({ labels });
};

const draftAfterPicking = (
  question: AskedQuestion,
  draft: QuestionDraft,
  label: string,
): QuestionDraft => {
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

const OptionWords = ({
  id,
  label,
  description,
}: {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}) => (
  <>
    <span id={id} className="font-medium">
      {label}
    </span>
    {description.length === 0 ? null : (
      <span id={`${id}-description`} className="text-[13px] text-pretty text-muted-foreground">
        {description}
      </span>
    )}
  </>
);

interface QuestionFieldsProps {
  readonly question: AskedQuestion;
  /** The name of the question's options as one group, unique in the page. */
  readonly group: string;
  /** Its place among the request's questions, from 1, and how many there are. */
  readonly number: number;
  readonly count: number;
  readonly draft: QuestionDraft;
  /** Whether the question was asked to go on without an answer, and still has none. */
  readonly invalid: boolean;
  readonly onDraft: (draft: QuestionDraft) => void;
  /** Goes on, as Enter in the field of the own answer does. */
  readonly onEnter: () => void;
}

const QuestionFields = ({
  draft,
  group,
  invalid,
  number,
  count,
  onDraft,
  onEnter,
  question,
}: QuestionFieldsProps) => {
  const ownGiven = draft.own.trim().length > 0;
  const optionCards = question.options.map((option, index) => {
    const id = `${group}-${index}`;
    return {
      option,
      labelledBy: id,
      describedBy: option.description.length === 0 ? undefined : `${id}-description`,
      words: <OptionWords id={id} label={option.label} description={option.description} />,
    };
  });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-3 w-full">
        {count > 1 ? (
          <span className="mb-3 block text-xs font-medium text-muted-foreground tabular-nums">
            {text("session.request.questionNumber", {
              number: String(number),
              count: String(count),
            })}
          </span>
        ) : null}
        <span className="block text-sm leading-snug font-medium text-pretty">{question.text}</span>
      </legend>
      {question.multiSelect ? (
        <div className="grid min-w-0 gap-1.5">
          {optionCards.map(({ option, labelledBy, describedBy, words }) => (
            <ChoiceCheckbox
              key={option.label}
              labelledBy={labelledBy}
              describedBy={describedBy}
              invalid={invalid}
              checked={!ownGiven && draft.picked.includes(option.label)}
              onCheckedChange={() => onDraft(draftAfterPicking(question, draft, option.label))}
            >
              {words}
            </ChoiceCheckbox>
          ))}
        </div>
      ) : (
        <ChoiceRadioGroup
          value={ownGiven ? null : (draft.picked[0] ?? null)}
          onValueChange={(label) => onDraft(draftAfterPicking(question, draft, String(label)))}
        >
          {optionCards.map(({ option, labelledBy, describedBy, words }) => (
            <ChoiceRadio
              key={option.label}
              value={option.label}
              labelledBy={labelledBy}
              describedBy={describedBy}
              invalid={invalid}
            >
              {words}
            </ChoiceRadio>
          ))}
        </ChoiceRadioGroup>
      )}
      <Input
        aria-label={text("session.request.ownAnswer", { question: question.text })}
        placeholder={text("session.request.ownAnswerPlaceholder")}
        value={draft.own}
        aria-invalid={invalid || undefined}
        onChange={(event) => onDraft({ picked: [], own: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onEnter();
          }
        }}
      />
    </fieldset>
  );
};

/**
 * The card of a question request, one question at a time, its options one to pick or several
 * to tick, or the user's own answer in their place. Previous goes back beside Stop, Next goes
 * on, and on the last step Send. Next and Send go on once the question shown has an answer,
 * and mark it while it has none; Send sends once every question has one.
 */
export const QuestionCard = ({ request: question, onAnswer, ...props }: CardProps<Question>) => {
  const [drafts, setDrafts] = useState<ReadonlyArray<QuestionDraft>>(() =>
    question.questions.map(() => emptyDraft),
  );
  const [step, setStep] = useState(0);
  const [stepWantingAnswer, setStepWantingAnswer] = useState<number | null>(null);
  const count = question.questions.length;
  const answers = question.questions.map((asked, index) =>
    answerOfDraft(asked, drafts[index] ?? emptyDraft),
  );
  const givenAnswers = answers.flatMap((answer) => (answer === undefined ? [] : [answer]));
  const asked = question.questions[step];
  const last = step === count - 1;
  const goOn = () => {
    const unanswered = answers.indexOf(undefined);
    if (answers[step] === undefined || (last && unanswered !== -1)) {
      const at = answers[step] === undefined ? step : unanswered;
      setStep(at);
      setStepWantingAnswer(at);
    } else if (!last) {
      setStep(step + 1);
    } else if (!props.busy) {
      onAnswer(new QuestionAnswers({ answers: givenAnswers }));
    }
  };
  return (
    <Frame
      {...props}
      besideStop={
        step === 0 ? null : (
          <Button type="button" variant="outline" onClick={() => setStep(step - 1)}>
            {text("session.request.previous")}
          </Button>
        )
      }
      answers={
        <Button type="button" disabled={last && props.busy} onClick={goOn}>
          {text(last ? "session.request.sendAnswers" : "session.request.next")}
        </Button>
      }
    >
      {asked === undefined ? null : (
        <QuestionFields
          key={step}
          question={asked}
          group={`${props.item.id}-${step}`}
          number={step + 1}
          count={count}
          draft={drafts[step] ?? emptyDraft}
          invalid={stepWantingAnswer === step && answers[step] === undefined}
          onDraft={(changed) =>
            setDrafts((all) => all.map((before, at) => (at === step ? changed : before)))
          }
          onEnter={goOn}
        />
      )}
    </Frame>
  );
};
