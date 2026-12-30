// What no agent may run: a Git command that skips the repo's hooks. Pure, so `node --test` can check it.
// It stops a slip, not somebody set on it: a script file and `bash -c "…"` are not looked into.
// The rule: AGENTS.md, "Hooks".

export type Verdict = { kind: "allow" } | { kind: "block"; reason: string };

const HOW =
  'Every commit runs the hooks: fix what the hook reports and commit again. See AGENTS.md, "Hooks".';

// Where a shell command can start: line start, after ; & | ( ` or $(, or after do/then.
const AT_COMMAND = String.raw`(?:^|[\n;&|(\x60]|\bdo\s|\bthen\s)\s*`;
// `git` as a word or at the end of a path, with the options before its subcommand.
const GIT = String.raw`(?:^|[\s;&|(\x60/])git(?:\s+(?:-[Cc]\s+\S+|-\S+))*\s+`;
const REST = String.raw`\b[^\n;&|]*\s`;

// The commands that take a message, and their options whose value is the next word, whatever it
// looks like: in `git commit -m --no-verify` the flag is the message.
const TAKES_A_MESSAGE = new RegExp(GIT + String.raw`(?:commit|merge)\b[^\n;&|]*`, "g");
const VALUE_OF_AN_OPTION = new RegExp(
  String.raw`(\s(?:-[apqsveiozn]*[mFCct]|--(?:message|file|reuse-message|reedit-message|template|` +
    String.raw`author|date|fixup|squash|trailer|cleanup|pathspec-from-file)))[^\S\n]+[^\s;&|)]+`,
  "g",
);

const SKIPPING_COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    new RegExp(GIT + "(?:commit|merge|pull|push|rebase|am)" + REST + String.raw`--no-verify\b`),
    "--no-verify",
  ],
  // `-n` may stand in one word with other options, as in `-qnm`; after -m, -F, -C, -c, -t, -u and -S
  // the rest of the word is that option's value.
  [new RegExp(GIT + "commit" + REST + "-[apqsveioz]*n"), "git commit -n"],
  // The three names under which the hooks' own script (`.vite-hooks/_/h`) looks for a 0.
  [
    new RegExp(
      AT_COMMAND +
        String.raw`(?:(?:export|env)\s+|\w+=\S*\s+)*(?:VP_GIT_HOOKS|VITE_GIT_HOOKS|HUSKY)=0(?![^\s;&|)])`,
    ),
    "VP_GIT_HOOKS=0",
  ],
];

// A heredoc's text, a comment, what is quoted, and a commit's message run nothing. A quoted single
// word elsewhere, such as "0", stays.
const withoutTexts = (command: string): string =>
  command
    .replace(/\\\n/g, " ")
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|\)|$)/g, "$3")
    .replace(
      /\\.|(?<=^|\s)#[^\n]*|'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"/g,
      (_, single?: string, double?: string) => {
        const quoted = single ?? double ?? "";
        return /^[\w./=-]+$/.test(quoted) ? quoted : "''";
      },
    )
    .replace(TAKES_A_MESSAGE, (git) => git.replace(VALUE_OF_AN_OPTION, "$1 ''"));

export function verdict(toolName: string, input: Record<string, unknown>): Verdict {
  if (toolName !== "bash") return { kind: "allow" };
  const command = withoutTexts(typeof input.command === "string" ? input.command : "");
  for (const [pattern, name] of SKIPPING_COMMANDS) {
    if (pattern.test(command)) {
      return { kind: "block", reason: `Blocked: \`${name}\` skips the repo's Git hooks. ${HOW}` };
    }
  }
  return { kind: "allow" };
}
