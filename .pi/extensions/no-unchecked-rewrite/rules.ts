// What no agent may run: Python in a `bash` call that reads a file, replaces text in it and writes it
// back, with nothing that would tell a replacement that matched nothing. Pure, so `node --test` can
// check it. It stops a slip, not somebody set on it: a script that is only run, not written, in the
// call is not looked into, and any check at all in the script lets it pass.

export type Verdict = { kind: "allow" } | { kind: "block"; reason: string };

const REASON =
  "Blocked: this Python writes a file back after replacing text in it, and a replacement that " +
  "matched nothing would pass unnoticed. Use the edit tool, or assert that each old text matched " +
  "before writing the file.";

// A heredoc: the shell line that opens it, and its text.
const HEREDOC = /([^\n]*)<<-?\s*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?)\n\s*\3(?=\s|\)|$)/g;
const PYTHON = String.raw`(?:^|[\s;&|(/])(?:python|python3|python3\.\d+)`;
const RUNS_PYTHON = new RegExp(PYTHON + String.raw`(?=\s|$)`);
const WRITES_PYTHON = /[\w/.-]+\.py\b/;
const PYTHON_INLINE = new RegExp(
  PYTHON + String.raw`(?:\s+-[a-zA-Z]+)*\s+-c\s+(?:'([^']*)'|"((?:[^"\\]|\\[\s\S])*)")`,
  "g",
);

// A Python file started by its own path, without naming Python.
const RUNS_A_SCRIPT = /(?:^|[;&|(\n])\s*[\w/.-]+\.py\b/;

const pythonIn = (command: string): string[] => {
  const scripts: string[] = [];
  const shellLines = command.replace(HEREDOC, "$1 $4\n");
  const runsSome = RUNS_PYTHON.test(shellLines) || RUNS_A_SCRIPT.test(shellLines);
  const withoutHeredocs = command.replace(HEREDOC, (_, before, _quote, _tag, after, text) => {
    const line = `${before} ${after}`;
    if (RUNS_PYTHON.test(line) || (runsSome && WRITES_PYTHON.test(line))) scripts.push(text);
    return `${line}\n`;
  });
  for (const [, single, double] of withoutHeredocs.matchAll(PYTHON_INLINE))
    scripts.push(single ?? (double ?? "").replace(/\\(["\\$\x60])/g, "$1"));
  return scripts;
};

// A Python comment or string, with the string's quotes and text.
const COMMENT_OR_STRING =
  /#[^\n]*|(?:\b[rRbBfFuU]{1,2})?(?:"""((?:[^\\]|\\[\s\S])*?)"""|'''((?:[^\\]|\\[\s\S])*?)'''|"((?:[^"\\\n]|\\[\s\S])*)"|'((?:[^'\\\n]|\\[\s\S])*)')/g;
const OPEN_MODE = /^[rwaxbt+]{1,3}$/;

// The script with each string as one word: the same word for the same text, so that a file's name is
// still told from another's, and an `open` mode as it is. Comments go.
const withoutTexts = (script: string): string => {
  const words = new Map<string, string>();
  return script
    .replace(COMMENT_OR_STRING, (found: string, ...texts: (string | undefined)[]) => {
      if (found.startsWith("#")) return "";
      const text = texts.slice(0, 4).find((each) => each !== undefined) ?? "";
      if (OPEN_MODE.test(text)) return `"${text}"`;
      const word = words.get(text) ?? `"S${words.size}"`;
      words.set(text, word);
      return word;
    })
    .replace(/\\\n/g, " ");
};

// The arguments of the call whose opening bracket stands at `open`.
const argumentsAt = (code: string, open: number): string[] => {
  const given = [""];
  let depth = 0;
  for (const letter of code.slice(open)) {
    if (")]}".includes(letter)) depth -= 1;
    if (depth === 0 && letter === ")") break;
    if (depth === 1 && letter === ",") given.push("");
    else if (depth > 0) given[given.length - 1] += letter;
    if ("([{".includes(letter)) depth += 1;
  }
  return given.map((each) => each.trim()).filter((each) => each !== "");
};

type Call = { receiver: string; given: string[] };

// What a method is called on: the names, dots, indexes and calls that end at the dot at `end`.
const receiverBefore = (code: string, end: number): string => {
  let depth = 0;
  let start = end;
  while (start > 0) {
    const letter = code[start - 1] ?? "";
    if (")]".includes(letter)) depth += 1;
    else if ("([".includes(letter)) depth -= 1;
    else if (depth === 0 && !/[\w."]/.test(letter)) break;
    if (depth < 0) break;
    start -= 1;
  }
  return code.slice(start, end);
};

const methodCalls = (code: string, names: string): Call[] =>
  [...code.matchAll(new RegExp(String.raw`\.(?:${names})\s*\(`, "g"))].map((found) => ({
    receiver: receiverBefore(code, found.index),
    given: argumentsAt(code, found.index + found[0].length - 1),
  }));

const isNamed = (argument: string) => /^\w+\s*=(?!=)/.test(argument);

// The old text of each replacement: of `text.replace(old, new)`, and not of `path.replace(target)`,
// `os.replace(from, to)` or `date.replace(day=1)`; and of `re.sub` or a pattern's own `sub`.
const replacedIn = (code: string): string[] => [
  ...methodCalls(code, "replace")
    .filter(
      ({ receiver, given }) =>
        receiver !== "os" && given.filter((each) => !isNamed(each)).length >= 2,
    )
    .map(({ given }) => given[0] ?? ""),
  ...methodCalls(code, "sub").map(({ receiver, given }) =>
    receiver === "re" ? (given[0] ?? "") : receiver,
  ),
];

const fileOf = (named: string): string =>
  named.replace(/\s+/g, "").replace(/^(?:pathlib\.)?Path\((.*)\)$/, "$1");

const modeOf = (given: string[], position: number): string =>
  /"([rwaxbt+]+)"$/.exec(
    given.find((each) => /^mode\s*=/.test(each)) ?? given[position] ?? "",
  )?.[1] ?? "r";

// The files the script opens, by the words that name them.
const filesOf = (code: string): { read: Set<string>; written: Set<string> } => {
  const read = new Set<string>();
  const written = new Set<string>();
  const opened = (named: string, mode: string) => {
    if (/[r+]/.test(mode)) read.add(fileOf(named));
    if (/[wx+]/.test(mode)) written.add(fileOf(named));
  };
  for (const { receiver } of methodCalls(code, "read_text|read_bytes")) read.add(fileOf(receiver));
  for (const { receiver } of methodCalls(code, "write_text|write_bytes"))
    written.add(fileOf(receiver));
  for (const { receiver, given } of methodCalls(code, "open")) opened(receiver, modeOf(given, 0));
  for (const found of code.matchAll(/(?<![\w.])open\s*\(/g)) {
    const given = argumentsAt(code, found.index + found[0].length - 1);
    opened(given[0] ?? "", modeOf(given, 1));
  }
  return { read, written };
};

const writesBack = (code: string): boolean => {
  const { read, written } = filesOf(code);
  return [...written].some((file) => read.has(file));
};

// What can tell that an old text was not there: an assertion, a count, a match looked at, a
// comparison, or `old in text`; the `in` of a loop and `__name__ == "__main__"` tell nothing.
const CHECK =
  /\bassert\b|\.(?:count|subn|search|match|fullmatch|finditer|findall)\s*\(|[=!]=|\bin\b/;

const checks = (code: string): boolean =>
  CHECK.test(code.replace(/__name__\s*==/g, "").replace(/\bfor\s+[\w\s,()*]+?\s+in\b/g, ""));

// `text.index(old)` fails where the old text is missing, but only for that one: a script that cuts
// with it and replaces another text, written out in the call, is still unchecked. `text.find(old)`
// gives -1 there, which counts only where the script compares something by size.
const ORDERS = /(?<![-<>])[<>](?![<>])/;
const eachWasLookedFor = (code: string, replaced: string[]): boolean => {
  const lookedFor = methodCalls(code, ORDERS.test(code) ? "index|find" : "index").map(
    ({ given }) => given[0],
  );
  return (
    lookedFor.length > 0 &&
    replaced.every((old) => lookedFor.includes(old) || !/^r?"S\d+"$/.test(old))
  );
};

const rewritesUnchecked = (script: string): boolean => {
  const code = withoutTexts(script);
  const replaced = replacedIn(code);
  return (
    replaced.length > 0 && writesBack(code) && !checks(code) && !eachWasLookedFor(code, replaced)
  );
};

export function verdict(toolName: string, input: Record<string, unknown>): Verdict {
  if (toolName !== "bash") return { kind: "allow" };
  const command = typeof input.command === "string" ? input.command : "";
  return pythonIn(command).some(rewritesUnchecked)
    ? { kind: "block", reason: REASON }
    : { kind: "allow" };
}
