import { utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { runScript, throwawayFolder } from "./test-support/working-tree-copies.ts";

const answer = (usage: Record<string, number>, stopReason = "stop") =>
  JSON.stringify({ type: "message", message: { role: "assistant", usage, stopReason } });

const question = JSON.stringify({ type: "message", message: { role: "user", content: "Hello." } });

const sessionOf = (...lines: ReadonlyArray<string>) => {
  const file = join(throwawayFolder(), "session.jsonl");
  writeFileSync(file, lines.join("\n"));
  return file;
};

const sizeOf = (...lines: ReadonlyArray<string>) =>
  runScript("context-size.py", [sessionOf(...lines)]).stdout;

const whole = { input: 2, output: 994, cacheRead: 180_000, cacheWrite: 1998, totalTokens: 182_994 };

describe("the size of a Pi session's context", () => {
  it("is what the newest answer reports, as a line to read or as the number alone", () => {
    const file = sessionOf(question, answer({ totalTokens: 50 }), question, answer(whole), "");

    expect(runScript("context-size.py", [file]).stdout).toBe("182,994 tokens\n");
    expect(runScript("context-size.py", ["--raw", file]).stdout).toBe("182994\n");
  });

  it("is added up where the answer names no total", () => {
    const { totalTokens: _, ...parts } = whole;

    expect(sizeOf(answer(parts))).toBe("182,994 tokens\n");
    expect(sizeOf(answer({ input: 3, output: 4 }))).toBe("7 tokens\n");
  });

  it("is that of the last whole line where Pi is still writing the next one", () => {
    expect(sizeOf(answer(whole), answer({ totalTokens: 9 }).slice(0, -20))).toBe(
      "182,994 tokens\n",
    );
  });

  it("is not taken from a failed or cut answer, nor from usage outside the conversation", () => {
    const warming = JSON.stringify({ type: "usage", kind: "cache_warm", usage: whole });

    expect(
      sizeOf(
        answer({ totalTokens: 70 }),
        answer(whole, "error"),
        answer(whole, "aborted"),
        warming,
      ),
    ).toBe("70 tokens\n");
  });

  it("is the 0 that the newest answer names, and the one before where it names nothing", () => {
    expect(sizeOf(answer(whole), answer({ totalTokens: 0 }))).toBe("0 tokens\n");
    expect(sizeOf(answer(whole), answer({}))).toBe("182,994 tokens\n");
  });

  it("fails on a whole line that is no entry of a session, and names it", () => {
    const wordsForACount =
      '{"type":"message","message":{"role":"assistant","usage":{"input":"7"}}}';

    for (const [line, told] of [
      ["null", "the entry is no JSON object"],
      ['{"type":"message","message":[]}', "its message is no JSON object"],
      [
        '{"type":"message","message":{"role":"assistant","usage":7}}',
        "its usage is no JSON object",
      ],
      [wordsForACount, "input is no count of tokens"],
      ['{"type":"mess', ""],
      ["", ""],
      ['{"type":"usage","count":NaN}', "NaN is no JSON"],
      ['{"type":"usage","count":-Infinity}', "-Infinity is no JSON"],
    ] as const) {
      const file = sessionOf(answer(whole), line, answer(whole), "");

      const run = runScript("context-size.py", ["--raw", file]);

      expect(run.stderr).toContain(`${file}:2: ${told}`);
      expect(run.stdout).toBe("");
      expect(run.status).toBe(1);
    }
    expect(runScript("context-size.py", [sessionOf(answer(whole), "null")]).status).toBe(1);
  });

  it("is 0 before the first answer", () => {
    const file = sessionOf(question);

    expect(runScript("context-size.py", [file]).stdout).toBe("0 tokens\n");
    expect(runScript("context-size.py", ["--raw", file]).stdout).toBe("0\n");
    expect(sizeOf()).toBe("0 tokens\n");
  });

  it("is read from the running session, or from the newest one of a folder", () => {
    const session = sessionOf(answer(whole));
    const folder = throwawayFolder();
    for (const [name, tokens, writtenAt] of [
      ["a", 1, 100],
      ["b", 2, 300],
      ["c", 3, 200],
    ] as const) {
      const file = join(folder, `${name}.jsonl`);
      writeFileSync(file, answer({ totalTokens: tokens }));
      utimesSync(file, writtenAt, writtenAt);
    }

    expect(runScript("context-size.py", [], { session }).stdout).toBe("182,994 tokens\n");
    expect(runScript("context-size.py", ["--session-dir", folder], { session }).stdout).toBe(
      "2 tokens\n",
    );
  });

  it("fails where there is no session to read, and says so", () => {
    const folder = throwawayFolder();
    const missing = join(folder, "none.jsonl");

    for (const [args, told] of [
      [[], "PI_SESSION_FILE is not set"],
      [[missing], `cannot read ${missing}`],
      [["--session-dir", folder], `no session file in ${folder}`],
    ] as const) {
      const run = runScript("context-size.py", args);

      expect(run.stderr).toContain(told);
      expect(run.stdout).toBe("");
      expect(run.status).toBe(1);
    }
  });
});
