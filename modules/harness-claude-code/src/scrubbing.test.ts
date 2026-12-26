/**
 * Every committed recording holds only what Claude Code said about the scratch folder:
 * nothing the recorder leaves out, and no path of the Mac or account it was made on.
 */
import { assert, describe, it } from "@effect/vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readRecording, recordingsFolder } from "./recordings.ts";
import { leakedPaths, tidied } from "./scrubbing.ts";

const recordings = readdirSync(recordingsFolder)
  .filter((file) => file.endsWith(".jsonl"))
  .map((file) => file.slice(0, -".jsonl".length));

describe("the committed recordings", () => {
  it("are there", () => {
    assert.isAbove(recordings.length, 0);
  });

  for (const name of recordings) {
    it(`${name} holds nothing the recorder leaves out`, () => {
      for (const entry of readRecording(name)) {
        assert.deepStrictEqual(tidied(entry), [entry]);
      }
    });

    it(`${name} names no path of the Mac it was made on`, () => {
      assert.deepStrictEqual(
        leakedPaths(readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8")),
        [],
      );
    });
  }
});

describe("the check of a recording's paths", () => {
  it("finds a home folder, Claude Code's folder for temporary files and a system folder", () => {
    assert.deepStrictEqual(
      leakedPaths(
        '{"cwd":"/Users/daniel/code","dir":"-Users-daniel-code","tmp":"/tmp/claude-501/x","home":"/home/someuser","v":"/var/folders/ab/T"}',
      ),
      ["/Users/daniel", "-Users-daniel", "/home/someuser", "/var/folders/ab/T", "/tmp/claude-501"],
    );
  });

  it("passes the paths a recording says in their place", () => {
    assert.deepStrictEqual(
      leakedPaths(
        '{"cwd":"/scratch/work","dir":"-scratch-work","c":"/Users/someone/.claude","tmp":"/tmp/claude-someone"}',
      ),
      [],
    );
  });
});
