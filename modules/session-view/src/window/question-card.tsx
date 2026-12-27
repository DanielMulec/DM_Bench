/**
 * The questions of a question request, as variant A of the session view's prototype draws
 * them, all on the one card: each numbered, with its header as a chip, its text, its options
 * as cards the whole width of the question, each with its description, one to pick or
 * several to tick, and a field for the user's own answer in place of an option.
 */
import { text } from "@dm-bench/core/texts";
import { OwnAnswer, PickedOptions } from "@dm-bench/core/shapes";
import type { AskedQuestion, QuestionAnswer } from "@dm-bench/core/shapes";
import { Badge } from "@dm-bench/ui/badge";
import { ChoiceCheckbox, ChoiceRadio, ChoiceRadioGroup } from "@dm-bench/ui/choice";
import { Input } from "@dm-bench/ui/input";

/** What the user has given a question so far: the options picked, and own words. */
export interface QuestionDraft {
  readonly picked: ReadonlyArray<string>;
  readonly own: string;
}

export const emptyDraft: QuestionDraft = { picked: [], own: "" };

/**
 * The answer to one question, once it has one: the user's own words when there are any, else
 * the options picked, in the order the question offers them.
 */
export const answerOf = (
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

// An option's words on its card: its label, and its description under it.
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

/** One question: its number, its header and text, its options, and an own answer. */
export const QuestionFields = ({
  draft,
  group,
  number,
  count,
  onDraft,
  question,
}: {
  readonly question: AskedQuestion;
  /** The name of the question's options as one group, unique in the page. */
  readonly group: string;
  /** Its place among the request's questions, from 1, and how many there are. */
  readonly number: number;
  readonly count: number;
  readonly draft: QuestionDraft;
  readonly onDraft: (draft: QuestionDraft) => void;
}) => {
  const ownGiven = draft.own.trim().length > 0;
  // Each option's card, whichever kind of choice it is: the ids of its words, and its words.
  const cards = question.options.map((option, index) => {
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
      <legend className="mb-2 w-full">
        <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground tabular-nums">
          {count > 1
            ? text("session.request.questionNumber", {
                number: String(number),
                count: String(count),
              })
            : null}
          <Badge>{question.header}</Badge>
        </span>
        <span className="mt-1.5 block text-sm leading-snug font-medium text-pretty">
          {question.text}
        </span>
      </legend>
      {question.multiSelect ? (
        <p className="-mt-1 text-xs text-muted-foreground">
          {text("session.request.severalAllowed")}
        </p>
      ) : null}
      {question.multiSelect ? (
        <div className="grid min-w-0 gap-1.5">
          {cards.map(({ option, labelledBy, describedBy, words }) => (
            <ChoiceCheckbox
              key={option.label}
              labelledBy={labelledBy}
              describedBy={describedBy}
              checked={!ownGiven && draft.picked.includes(option.label)}
              onCheckedChange={() => onDraft(picking(question, draft, option.label))}
            >
              {words}
            </ChoiceCheckbox>
          ))}
        </div>
      ) : (
        <ChoiceRadioGroup
          value={ownGiven ? null : (draft.picked[0] ?? null)}
          onValueChange={(label) => onDraft(picking(question, draft, String(label)))}
        >
          {cards.map(({ option, labelledBy, describedBy, words }) => (
            <ChoiceRadio
              key={option.label}
              value={option.label}
              labelledBy={labelledBy}
              describedBy={describedBy}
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
        onChange={(event) => onDraft({ picked: [], own: event.target.value })}
      />
    </fieldset>
  );
};
