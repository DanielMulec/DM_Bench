import { readFileSync, statSync } from "node:fs";
import { stderr, stdout } from "node:process";

const journeysFile = "docs/agents/qa-journeys.md";
const mostCharacters = 950;

const lastBareNumber = 174;

const startsWithAnId = /^\s*(?:[-*+]\s+J-?\d|(?:[-*+]\s+)?\*\*\s*J[-\d])/u;
const startsWithParts =
  /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(?:\*\*[^*]+\*\*\s+· |(?:\*\*[^*·]+|[^\s*·]+) · [A-Za-z] · )/u;
const partsOfAJourney =
  /^- \*\*(?<id>[^*]+)\*\* · (?<mode>[^·]*) · \*\*(?<title>\s*[^*\s][^*]*)\*\*(?<body>.*)$/u;
const bareId = /^J-(?<number>\d{3})$/u;
const letteredId = /^J-\d+[a-z]+$/u;
const idsNamed = /(?<![\w-])J-\d[\w-]*/gu;
const codeSpans = /`[^`]*`/gu;
const markedExamples = /\(for example [^()]*\)/gu;
const testPath = /\.test\.tsx?$/u;
const pathJoiners = /\b(?:and|or)\b/gu;
const letter = /\p{L}/u;
const somethingSeen = /[\p{L}\p{N}\p{Sc}\p{Sm}\p{So}]/u;

interface Line {
  readonly number: number;
  readonly text: string;
}

interface Journey extends Line {
  readonly id: string;
  readonly mode: string;
  readonly title: string;
  readonly body: string;
}

interface Fault {
  readonly line: number;
  readonly what: string;
}

const journeyIn = ({ number, text }: Line): Journey | undefined => {
  const parts = partsOfAJourney.exec(text)?.groups;
  return parts === undefined
    ? undefined
    : {
        number,
        text,
        id: parts["id"] ?? "",
        mode: parts["mode"] ?? "",
        title: parts["title"] ?? "",
        body: parts["body"] ?? "",
      };
};

const looksLikeAJourney = ({ text }: Line): boolean =>
  startsWithAnId.test(text) || startsWithParts.test(text);

const formFaults = (malformed: ReadonlyArray<Line>): ReadonlyArray<Fault> =>
  malformed.map(({ number }) => ({
    line: number,
    what: 'This looks like a journey and is not in a journey\'s form: write "- **J-109a** · H · **Its title.** What the user does → what must then be seen.", with nothing before the "-".',
  }));

const isJourneyId = (id: string): boolean => {
  const bare = Number(bareId.exec(id)?.groups?.["number"] ?? 0);
  return letteredId.test(id) || (bare >= 1 && bare <= lastBareNumber);
};

const idFaults = (journeys: ReadonlyArray<Journey>): ReadonlyArray<Fault> => {
  const first = new Map<string, number>();
  return journeys.flatMap(({ id, number }) => {
    if (!isJourneyId(id)) {
      return [
        {
          line: number,
          what: `"${id}" is no journey id: write J- and the ticket's number with a letter, such as J-109a; only the journeys from before that rule, J-001 to J-${lastBareNumber}, have a number alone.`,
        },
      ];
    }
    const defined = first.get(id);
    if (defined !== undefined) {
      return [{ line: number, what: `${id} is defined on line ${defined} already.` }];
    }
    first.set(id, number);
    return [];
  });
};

const withoutExamples = (text: string): string =>
  text.replaceAll(markedExamples, (example) => example.replaceAll(codeSpans, ""));

const referenceFaults = (
  around: ReadonlyArray<Line>,
  journeys: ReadonlyArray<Journey>,
): ReadonlyArray<Fault> => {
  const defined = new Set(journeys.map(({ id }) => id));
  const faultsIn = (number: number, referenceText: string) =>
    [...new Set(referenceText.match(idsNamed))].flatMap((id) =>
      defined.has(id)
        ? []
        : [{ line: number, what: `${id} is named, but no journey has that id.` }],
    );
  return [
    ...around.flatMap(({ number, text }) => faultsIn(number, withoutExamples(text))),
    ...journeys.flatMap(({ body, number, title }) => faultsIn(number, `${title} ${body}`)),
  ];
};

const modeFaults = ({ body, id, mode, number }: Journey): ReadonlyArray<Fault> => {
  if (!["H", "V", "I", "T"].includes(mode)) {
    return [
      {
        line: number,
        what: `${id} does not say how it is run: write " · H · ", " · V · ", " · I · " or " · T · " after its id.`,
      },
    ];
  }
  const outcomes = body.split("→").slice(1);
  return mode === "T" ||
    (outcomes.length > 0 && outcomes.every((outcome) => somethingSeen.test(outcome)))
    ? []
    : [{ line: number, what: `${id} has no "→" with what must then be seen after its title.` }];
};

const testFileFaults = (
  { body, id, mode, number, title }: Journey,
  isFile: (path: string) => boolean,
): ReadonlyArray<Fault> => {
  const testFiles = (`${title} ${body}`.match(codeSpans) ?? [])
    .map((span) => span.slice(1, -1))
    .filter((span) => testPath.test(span));
  const reason = body.replaceAll(codeSpans, "").replaceAll(pathJoiners, "");
  return [
    ...(mode === "T" && testFiles.length === 0
      ? [{ line: number, what: `${id} is for tests only and names no test file.` }]
      : []),
    ...(mode === "T" && !letter.test(reason)
      ? [{ line: number, what: `${id} is for tests only and does not say why it is not run live.` }]
      : []),
    ...testFiles
      .filter((path) => !isFile(path))
      .map((path) => ({ line: number, what: `${id} names ${path}, which is no file here.` })),
  ];
};

const lengthFaults = ({ id, number, text }: Journey): ReadonlyArray<Fault> =>
  text.length <= mostCharacters
    ? []
    : [
        {
          line: number,
          what: `${id} has ${text.length} characters, and a journey at most ${mostCharacters}: split it into lettered ones, such as J-142a and J-142b.`,
        },
      ];

export const faultsInJourneys = (
  markdown: string,
  isFile: (path: string) => boolean,
): ReadonlyArray<Fault> => {
  const lines = markdown.split("\n").map((text, at) => ({ number: at + 1, text }));
  const journeys: Array<Journey> = [];
  const malformed: Array<Line> = [];
  const around: Array<Line> = [];
  for (const line of lines) {
    const journey = journeyIn(line);
    if (journey !== undefined) {
      journeys.push(journey);
    } else if (looksLikeAJourney(line)) {
      malformed.push(line);
    } else {
      around.push(line);
    }
  }
  if (journeys.length === 0 && malformed.length === 0) {
    return [{ line: 1, what: "No journey was found." }];
  }
  return [
    ...formFaults(malformed),
    ...idFaults(journeys),
    ...referenceFaults(around, journeys),
    ...journeys.flatMap(modeFaults),
    ...journeys.flatMap((journey) => testFileFaults(journey, isFile)),
    ...journeys.flatMap(lengthFaults),
  ].toSorted((one, other) => one.line - other.line);
};

if (import.meta.main) {
  const faults = faultsInJourneys(
    readFileSync(journeysFile, "utf8"),
    (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true,
  );
  for (const { line, what } of faults) {
    stderr.write(`error: ${journeysFile}:${line}: ${what}\n`);
  }
  if (faults.length > 0) {
    process.exit(1);
  }
  stdout.write(`The check found no fault in the journeys of ${journeysFile}.\n`);
}
