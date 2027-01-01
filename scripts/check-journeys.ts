import { readFileSync, statSync } from "node:fs";
import { stderr, stdout } from "node:process";

const journeysFile = "docs/agents/qa-journeys.md";
const mostCharacters = 950;

const journeyLine = /^- \*\*(?:J|[^*]+\*\* · )/u;
const partsOfALine = /^- \*\*(?<id>[^*]*)\*\*(?: · (?<mode>[^·]*) · )?/u;
const wellFormedId = /^J-(?:\d{3}|\d+[a-z]+)$/u;
const idsNamed = /\bJ-\d\w*/gu;
const codeSpans = /`[^`]*`/gu;
const sourcePath = /^(?:packages|modules|programs|scripts)\/|\.test\.tsx?$/u;
const testPath = /\.test\.tsx?$/u;

interface Line {
  readonly number: number;
  readonly text: string;
}

interface Journey extends Line {
  readonly id: string;
  readonly mode: string | undefined;
}

interface Fault {
  readonly line: number;
  readonly what: string;
}

const journeyIn = ({ number, text }: Line): ReadonlyArray<Journey> => {
  const parts = journeyLine.test(text) ? partsOfALine.exec(text)?.groups : undefined;
  return parts === undefined
    ? []
    : [{ number, text, id: parts["id"] ?? "", mode: parts["mode"]?.trim() }];
};

const idFaults = (journeys: ReadonlyArray<Journey>): ReadonlyArray<Fault> => {
  const first = new Map<string, number>();
  return journeys.flatMap(({ id, number }) => {
    if (!wellFormedId.test(id)) {
      return [
        {
          line: number,
          what: `"${id}" is no journey id: write J- and the ticket's number with a letter, such as J-109a; only the journeys from before that rule have three digits alone.`,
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

const withoutExamples = (text: string): string => text.replaceAll(codeSpans, "");

const referenceFaults = (
  lines: ReadonlyArray<Line>,
  journeys: ReadonlyArray<Journey>,
): ReadonlyArray<Fault> => {
  const defined = new Set(journeys.map(({ id }) => id));
  const ofJourneys = new Set(journeys.map(({ number }) => number));
  return lines.flatMap(({ number, text }) => {
    const read = ofJourneys.has(number) ? text.replace(partsOfALine, "") : withoutExamples(text);
    return [...new Set(read.match(idsNamed))].flatMap((id) =>
      defined.has(id)
        ? []
        : [{ line: number, what: `${id} is named, but no journey has that id.` }],
    );
  });
};

const modeFaults = ({ id, mode, number, text }: Journey): ReadonlyArray<Fault> => {
  if (mode === undefined || !["H", "V", "I", "T"].includes(mode)) {
    return [
      {
        line: number,
        what: `${id} does not say how it is run: write " · H · ", " · V · ", " · I · " or " · T · " after its id.`,
      },
    ];
  }
  return mode === "T" || text.includes("→")
    ? []
    : [{ line: number, what: `${id} has no "→" with what must then be seen.` }];
};

const pathFaults = (
  { id, mode, number, text }: Journey,
  isFile: (path: string) => boolean,
): ReadonlyArray<Fault> => {
  const paths = (text.match(codeSpans) ?? [])
    .map((span) => span.slice(1, -1))
    .filter((span) => sourcePath.test(span));
  const missing = paths
    .filter((path) => !isFile(path))
    .map((path) => ({ line: number, what: `${id} names ${path}, which is no file here.` }));
  return mode === "T" && !paths.some((path) => testPath.test(path))
    ? [{ line: number, what: `${id} is for tests only and names no test file.` }, ...missing]
    : missing;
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
  const journeys = lines.flatMap(journeyIn);
  if (journeys.length === 0) {
    return [{ line: 1, what: "No journey was found." }];
  }
  return [
    ...idFaults(journeys),
    ...referenceFaults(lines, journeys),
    ...journeys.flatMap(modeFaults),
    ...journeys.flatMap((journey) => pathFaults(journey, isFile)),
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
