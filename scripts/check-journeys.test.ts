import { describe, expect, it } from "vite-plus/test";

import { faultsInJourneys } from "./check-journeys.ts";
import {
  copyWithLinkedPackages,
  plant,
  repo,
  runCheck,
} from "./test-support/working-tree-copies.ts";

const check = (folder: string) => runCheck(folder, "scripts/check-journeys.ts");

const testFile = "packages/core/src/queue.test.ts";
const isFile = (path: string) => path === testFile;
const live = (id: string, rest = "Press it → it is pressed.") =>
  `- **${id}** · H · **A title.** ${rest}`;
const testsOnly = (rest: string) => `- **J-002** · T · **A title.** ${rest}`;

const faultsOf = (...lines: ReadonlyArray<string>) =>
  faultsInJourneys(lines.join("\n"), isFile).map(({ line, what }) => `${line}: ${what}`);

describe("the check of the QA journeys", () => {
  it("passes journeys of each run mode, with old and lettered ids, references and an existing test file", () => {
    expect(
      faultsOf(
        "- **H, hidden:** a Development Copy.",
        live("J-001", "As J-109a and J-142ab → as in J-002, J-003 and J-004."),
        testsOnly(`Needs the clock: \`${testFile}\`.`),
        "- **J-003** · V · **A title.** Look → it is there.",
        "- **J-004** · I · **A title.** Look → it is there.",
        live("J-109a"),
        live("J-142ab"),
      ),
    ).toEqual([]);
  });

  it("fails an id that is defined twice, and names the line of the first", () => {
    expect(faultsOf(live("J-109a"), "", live("J-109a"))).toEqual([
      "3: J-109a is defined on line 1 already.",
    ]);
  });

  it("fails a malformed id", () => {
    for (const id of ["J-12", "J-1234", "J-109A", "J-109-a", "J-", "J109a", "K-109a", "109a"]) {
      expect(faultsOf(live(id)), id).toEqual([
        expect.stringContaining(`1: "${id}" is no journey id`),
      ]);
    }
  });

  it("fails a reference to no journey, in a journey and in the text around, but not an example in backticks there", () => {
    expect(
      faultsOf(
        "A new one is `J-109a`. The system's own switch belongs to J-014.",
        live("J-001", "As J-142 → as in `J-143`, J-001 and J-142a."),
        live("J-142a"),
      ),
    ).toEqual([
      "1: J-014 is named, but no journey has that id.",
      "2: J-142 is named, but no journey has that id.",
      "2: J-143 is named, but no journey has that id.",
    ]);
  });

  it("fails a run mode that is none of the four, and a missing one", () => {
    for (const line of [
      "- **J-001** · X · **A title.** Press it → it is pressed.",
      "- **J-001** · h · **A title.** Press it → it is pressed.",
      "- **J-001** **A title.** Press it → it is pressed.",
    ]) {
      expect(faultsOf(line), line).toEqual([
        expect.stringContaining("1: J-001 does not say how it is run"),
      ]);
    }
  });

  it("fails a live journey without an arrow, and no journey for tests only", () => {
    for (const mode of ["H", "V", "I"]) {
      expect(faultsOf(`- **J-001** · ${mode} · **A title.** Press it.`), mode).toEqual([
        '1: J-001 has no "→" with what must then be seen.',
      ]);
    }
    expect(faultsOf(testsOnly(`\`${testFile}\`.`))).toEqual([]);
  });

  it("fails a journey for tests only that names no test file", () => {
    expect(faultsOf(testsOnly("Needs the clock."))).toEqual([
      "1: J-002 is for tests only and names no test file.",
    ]);
  });

  it("fails a path that is no file, in a live journey too", () => {
    expect(
      faultsOf(
        live("J-001", "Press it → it is pressed: `modules/gone.test.ts`, `scripts/gone.ts`."),
        testsOnly(`\`${testFile}\`, \`gone.test.ts\`.`),
        live("J-003", "Pick `docs/notes.md` → `git` runs in `packages`."),
      ),
    ).toEqual([
      "1: J-001 names modules/gone.test.ts, which is no file here.",
      "1: J-001 names scripts/gone.ts, which is no file here.",
      "2: J-002 names gone.test.ts, which is no file here.",
    ]);
  });

  it("fails a journey of more than 950 characters, and says the limit", () => {
    const longest = live("J-001").padEnd(950, ".");

    expect(faultsOf(longest)).toEqual([]);
    expect(faultsOf(`${longest}.`)).toEqual([
      expect.stringContaining("1: J-001 has 951 characters, and a journey at most 950: split it"),
    ]);
  });

  it("fails a file without a journey", () => {
    expect(faultsOf("# QA journeys")).toEqual(["1: No journey was found."]);
  });

  it("names the file and the line of a planted fault, and passes this working tree", () => {
    const copy = copyWithLinkedPackages();
    plant(copy, {
      "docs/agents/qa-journeys.md": `# QA journeys\n\n${live("J-001", "Press it.")}\n`,
    });

    const planted = check(copy);
    const own = check(repo);

    expect(planted.output).toContain('docs/agents/qa-journeys.md:3: J-001 has no "→"');
    expect(planted.status).toBe(1);
    expect(own.status, own.output).toBe(0);
  });
});
