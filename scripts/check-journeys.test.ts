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
        live("J-001", "As J-109a and J-142ab → as in J-002, J-003 and J-174."),
        testsOnly(`Needs the clock: \`${testFile}\`.`),
        "- **J-003** · V · **A title.** Look → it is there.",
        "- **J-174** · I · **A title.** Look → it is there.",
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

  it("fails a bare number that is none of J-001 to J-174", () => {
    for (const id of ["J-000", "J-175", "J-999"]) {
      expect(faultsOf(live(id)), id).toEqual([
        expect.stringContaining(`1: "${id}" is no journey id`),
      ]);
    }
  });

  it("fails a line that looks like a journey and is not in its form, beside journeys and alone", () => {
    for (const line of [
      "- **J-001 · X · **Another title.** Press it.",
      "- **J-001 is pressed.",
      "- J-001 · H · **Another title.** Press it → it is pressed.",
      "- J-001 is pressed.",
      "  - **J-001** · X · **Another title.** Press it.",
      "  - **J-001 is pressed.",
      "- ** J-001 is pressed.",
      "- **J-abc is pressed.",
      "- **J-001** · H · ** ** Press it → it is pressed.",
      "- **J-001** · H · **** Press it → it is pressed.",
      "1. **K-001** · H · Press it → it is pressed.",
      "> - **J-001** · H · **Another title.** Press it → it is pressed.",
      "K-001 · H · **Another title.** Press it → it is pressed.",
      "* **J-001** · H · **Another title.** Press it → it is pressed.",
      "**J-001** · H · **Another title.** Press it → it is pressed.",
      "- **J-001** **Another title.** Press it → it is pressed.",
      "- **J-001** · H · Press it → it is pressed.",
      "- **K-001** · **Another title.** Press it → it is pressed.",
      "- **109a · H · **Another title.** Press it → it is pressed.",
    ]) {
      const fault = expect.stringContaining("This looks like a journey and is not in");
      expect(faultsOf(line), line).toEqual([fault]);
      expect(faultsOf(live("J-001"), line), line).toEqual([fault]);
    }
  });

  it("passes text around the journeys that has bold words, dots or a J- in it", () => {
    expect(
      faultsOf(
        "Use **bold** · not italics.",
        'Write " · H · " for a hidden run, as in H · V · I.',
        "- **Light and Dark:** as J-001 has it · in both.",
        "J-001 is the first.",
        "1. J-001 is the first.",
        "- J-shaped corners, as old-J-109a had.",
        live("J-001"),
      ),
    ).toEqual([]);
  });

  it("fails a reference to no journey, in a journey and in the text around it", () => {
    expect(
      faultsOf(
        "The system's own switch belongs to J-014. See `J-999` for the steps.",
        "- **Light and Dark:** as J-015 has it.",
        live("J-001", "As J-142 → as in `J-143`, J-001 and J-142a."),
        "- **J-002** · H · **As J-144 (for example `J-145`).** Press it → it is pressed.",
        live("J-142a"),
      ),
    ).toEqual([
      "1: J-014 is named, but no journey has that id.",
      "1: J-999 is named, but no journey has that id.",
      "2: J-015 is named, but no journey has that id.",
      "3: J-142 is named, but no journey has that id.",
      "3: J-143 is named, but no journey has that id.",
      "4: J-144 is named, but no journey has that id.",
      "4: J-145 is named, but no journey has that id.",
    ]);
  });

  it("reads a reference to its end, past a hyphen", () => {
    expect(faultsOf("See J-109a-old and J-109a.", live("J-109a"))).toEqual([
      "1: J-109a-old is named, but no journey has that id.",
    ]);
  });

  it("passes ids in backticks in a marked example around the journeys, and nothing else there", () => {
    expect(
      faultsOf(
        "It takes the next letter (for example `J-109a`, then `J-109b`), as `J-109c` did.",
        "It is split (for example J-142b).",
        live("J-001"),
      ),
    ).toEqual([
      "1: J-109c is named, but no journey has that id.",
      "2: J-142b is named, but no journey has that id.",
    ]);
  });

  it("fails a run mode that is none of the four", () => {
    for (const mode of ["X", "h", "HV", ""]) {
      expect(faultsOf(`- **J-001** · ${mode} · **A title.** Press it → it is pressed.`)).toEqual([
        expect.stringContaining("1: J-001 does not say how it is run"),
      ]);
    }
  });

  it("fails a live journey without an outcome after an arrow that stands after its title", () => {
    const fault = '1: J-001 has no "→" with what must then be seen after its title.';
    for (const mode of ["H", "V", "I"]) {
      expect(faultsOf(`- **J-001** · ${mode} · **A title.** Press it.`), mode).toEqual([fault]);
    }
    for (const line of [
      "- **J-001** · H · **An arrow → in the title.** Press it.",
      "- **J-001** · H · **An arrow → in the title.** Press it →",
      live("J-001", "Press it →"),
      live("J-001", "Press it → ."),
      live("J-001", 'Press it → "…", ``!'),
      live("J-001", "Press it → it is pressed. Press it again → "),
    ]) {
      expect(faultsOf(line), line).toEqual([fault]);
    }
  });

  it("passes an outcome of a number or a sign alone", () => {
    for (const outcome of ["0", "`0`.", "✓", "€", "+"]) {
      expect(faultsOf(live("J-001", `Press it → ${outcome}`)), outcome).toEqual([]);
    }
  });

  it("fails a journey for tests only that names no test file", () => {
    expect(faultsOf(testsOnly("Needs the clock."))).toEqual([
      "1: J-002 is for tests only and names no test file.",
    ]);
  });

  it("fails a journey for tests only that does not say why", () => {
    for (const rest of [
      `\`${testFile}\`.`,
      `\`${testFile}\`, \`${testFile}\` and \`${testFile}\`.`,
      `\`${testFile}\` or \`${testFile}\`.`,
      `(1) \`${testFile}\`; (2) \`${testFile}\`.`,
    ]) {
      expect(faultsOf(testsOnly(rest)), rest).toEqual([
        "1: J-002 is for tests only and does not say why it is not run live.",
      ]);
    }
  });

  it("fails a test file that is no file, in a live journey too, and no other path", () => {
    expect(
      faultsOf(
        live("J-001", "Press it → it is pressed: `modules/gone.test.ts`, `scripts/made.ts`."),
        testsOnly(`Needs the clock: \`${testFile}\`, \`gone.test.tsx\`.`),
        live("J-003", "Open `packages/core/` → `git` runs in `packages`."),
      ),
    ).toEqual([
      "1: J-001 names modules/gone.test.ts, which is no file here.",
      "2: J-002 names gone.test.tsx, which is no file here.",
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
