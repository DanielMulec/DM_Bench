/**
 * Every committed recording holds only what Claude Code said about the scratch folder:
 * nothing the recorder leaves out, and no path of the Mac or account it was made on.
 */
import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import { modeOptions } from "./modes.ts";
import { readRecording, recordedSettings, recordingsFolder } from "./recordings.ts";
import { leakedPaths, printedContextKept, summaryLeftOut, tidied } from "./scrubbing.ts";

// The first line of a recording: the version of Claude Code it was made from, or how and why
// it was written by hand.
const decodeAbout = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      about: Schema.Struct({
        claudeCode: Schema.optional(Schema.String),
        writtenByHand: Schema.optional(Schema.String),
        foldersOwnCommands: Schema.optional(Schema.Array(Schema.String)),
      }),
    }),
  ),
);

// The kinds of Claude Code's messages (type, or type/subtype) a committed recording holds, to a
// query or to a title call, each one looked at for what it tells about the Mac or the account. A new kind is added here once
// `tidied` in scrubbing.ts leaves out of it what is not about the conversation.
const lookedAtKinds = new Set([
  "assistant",
  "command_lifecycle",
  "rate_limit_event",
  "result/error_during_execution",
  "result/success",
  "stream_event",
  "system/background_tasks_changed",
  "system/compact_boundary",
  "system/init",
  "system/session_title_changed",
  "system/status",
  "system/task_notification",
  "system/task_progress",
  "system/task_started",
  "system/task_updated",
  "system/thinking_tokens",
  "user",
]);

// The kinds of lines a committed recording holds, by the field that names each, each one
// looked at for what it tells about the Mac or the account. A new kind is added here once
// `tidied` in scrubbing.ts writes it without what is not about the conversation.
const lookedAtLines = new Set([
  "about",
  "query",
  "startUp",
  "in",
  "out",
  "ask",
  "answered",
  "call",
  "titleCall",
  "titleOut",
  "named",
]);

// The field that names a line's kind: every field but its time and an ask's answer.
const lineKindOf = (line: string): ReadonlyArray<string> => {
  const parsed: unknown = JSON.parse(line);
  return typeof parsed === "object" && parsed !== null
    ? Object.keys(parsed).filter((key) => key !== "t" && key !== "answer")
    : [line];
};

const kindOf = (message: SDKMessage): string =>
  "subtype" in message ? `${message.type}/${String(message.subtype)}` : message.type;

const aboutOf = (name: string) =>
  decodeAbout(readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8").split("\n")[0] ?? "")
    .about;

// The commands the scratch folder's own files gave Claude Code, as the recording's `about`
// names them.
const foldersOwnCommandsOf = (name: string): ReadonlySet<string> =>
  new Set(aboutOf(name).foldersOwnCommands ?? []);

// What a start-up answer of a recording holds, and what each of its commands holds, as the
// recording's README lists it (#68).
const startUpFields = new Set(["models", "commands"]);
const commandFields = new Set(["name", "description", "argumentHint", "aliases", "builtin"]);

const decodeRawStartUp = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ startUp: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
  ),
);

const isArrayOf = Schema.is(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)));

// The start-up answers of a recording as its file holds them, before the playback reads them.
const rawStartUpsOf = (name: string) =>
  readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .flatMap((line) => {
      const { startUp } = decodeRawStartUp(line);
      if (startUp === undefined) {
        return [];
      }
      const commands = startUp["commands"];
      return [{ fields: Object.keys(startUp), commands: isArrayOf(commands) ? commands : [] }];
    });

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
        assert.deepStrictEqual(tidied(entry, foldersOwnCommandsOf(name)), [entry]);
      }
    });

    it(`${name} holds none of the user's own commands, skills or plugins: of the commands in a start-up answer, only Claude Code's own and the scratch folder's own, as the file holds them`, () => {
      const own = foldersOwnCommandsOf(name);
      const others = rawStartUpsOf(name).flatMap(({ fields, commands }) => [
        ...fields.filter((field) => !startUpFields.has(field)),
        ...commands.flatMap((command) => {
          const fieldsOf = Object.keys(command);
          const ownOrClaudeCodes =
            command["builtin"] === true ||
            (typeof command["name"] === "string" && own.has(command["name"]));
          return ownOrClaudeCodes && fieldsOf.every((field) => commandFields.has(field))
            ? []
            : [JSON.stringify(command)];
        }),
      ]);
      assert.deepStrictEqual(others, []);
    });

    it(`${name} holds only kinds of messages whose scrubbing was looked at`, () => {
      const kinds = readRecording(name).flatMap((entry) => {
        if ("out" in entry) {
          return [kindOf(entry.out)];
        }
        return "titleOut" in entry ? [kindOf(entry.titleOut)] : [];
      });
      assert.deepStrictEqual(
        kinds.filter((kind) => !lookedAtKinds.has(kind)),
        [],
      );
    });

    it(`${name} holds only kinds of lines whose scrubbing was looked at`, () => {
      const lines = readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0);
      assert.deepStrictEqual(
        lines.flatMap(lineKindOf).filter((kind) => !lookedAtLines.has(kind)),
        [],
      );
    });

    it(`${name} was made from the real Claude Code, or says that it was written by hand`, () => {
      const about = aboutOf(name);
      assert.notStrictEqual(about.claudeCode === undefined, about.writtenByHand === undefined);
    });

    it(`${name} names, for each query, the mode Claude Code reports it started in, and each mode it was set to before a next Turn`, () => {
      let named: string | null | undefined;
      const reported: Array<readonly [string | null | undefined, string]> = [];
      for (const entry of readRecording(name)) {
        if ("query" in entry) {
          named = entry.query.permissionMode;
        } else if (
          "call" in entry &&
          typeof entry.call === "object" &&
          "setPermissionMode" in entry.call
        ) {
          named = entry.call.setPermissionMode;
        } else if ("out" in entry && entry.out.type === "system" && entry.out.subtype === "init") {
          reported.push([named, entry.out.permissionMode]);
        }
      }
      assert.isAbove(reported.length, 0);
      for (const [query, init] of reported) {
        assert.strictEqual(query, init);
      }
      // The settings a test gives its Session start Claude Code in that mode.
      assert.strictEqual(modeOptions(recordedSettings(name)).permissionMode, reported[0]?.[0]);
    });

    it(`${name} names none of the account's MCP tools`, () => {
      assert.notInclude(readFileSync(join(recordingsFolder, `${name}.jsonl`), "utf8"), "mcp__");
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

// A report of the account's limits, as Claude Code delivers it.
const limit = (
  info: Extract<SDKMessage, { type: "rate_limit_event" }>["rate_limit_info"],
): SDKMessage => ({
  type: "rate_limit_event",
  rate_limit_info: info,
  uuid: "00000000-0000-4000-8000-000000000000",
  session_id: "a-conversation",
});

describe("what the recorder keeps of the account's limits", () => {
  it("keeps a limit that rejects the account, with only the limit and when it resets", () => {
    const rejected = {
      ...limit({
        status: "rejected",
        resetsAt: 1_798_351_200,
        rateLimitType: "five_hour",
        utilization: 1,
        overageStatus: "rejected",
        isUsingOverage: false,
      }),
      credential_expires_at: "2027-01-25T00:00:00.000Z",
    };

    assert.deepStrictEqual(tidied({ t: 5, out: rejected }), [
      {
        t: 5,
        out: limit({ status: "rejected", resetsAt: 1_798_351_200, rateLimitType: "five_hour" }),
      },
    ]);
  });

  it("leaves out every other report of the account's limits", () => {
    assert.deepStrictEqual(
      [
        ...tidied({ t: 5, out: limit({ status: "allowed", utilization: 0.2 }) }),
        ...tidied({ t: 6, out: limit({ status: "allowed_warning", resetsAt: 1_798_351_200 }) }),
      ],
      [],
    );
  });
});

describe("what the recorder keeps of the commands in a start-up answer", () => {
  it("keeps Claude Code's own commands and the scratch folder's own named, and leaves out the user's commands, skills and plugins", () => {
    const models = [{ value: "default", displayName: "Default" }];
    const own = { name: "scratch-greeting", description: "Greets (project)", argumentHint: "" };
    const compact = { name: "compact", description: "Compacts", argumentHint: "", builtin: true };
    const users = [
      { name: "code-review", description: "A skill of the user's", argumentHint: "" },
      { name: "frontend-design:frontend-design", description: "A plugin's", argumentHint: "" },
    ];

    assert.deepStrictEqual(
      tidied(
        { t: 3, startUp: { models, commands: [own, compact, ...users] } },
        new Set([own.name]),
      ),
      [{ t: 3, startUp: { models, commands: [own, compact] } }],
    );
    assert.deepStrictEqual(tidied({ t: 3, startUp: { models, commands: [own, ...users] } }), [
      { t: 3, startUp: { models, commands: [] } },
    ]);
  });
});

// What `/context` printed, in the form of `slash-context.jsonl` before the recorder cut it.
const printedContext = [
  "## Context Usage",
  "",
  "**Model:** claude-haiku-5-5  ",
  "**Tokens:** 30.8k / 1m (3%)",
  "",
  "### Estimated usage by category",
  "",
  "| Category | Tokens | Percentage |",
  "|----------|--------|------------|",
  "| Messages | 5.5k | 0.6% |",
  "",
  "### MCP Tools",
  "",
  "| Tool | Server | Tokens |",
  "|------|--------|--------|",
  "| mcp__someones_server__read | someones_server | 152 |",
  "",
  "### Skills",
  "",
  "| Skill | Source | Tokens |",
  "|-------|--------|--------|",
  "| someones-skill | User | ~310 |",
].join("\n");

const printedContextCut = printedContext.slice(0, printedContext.indexOf("\n\n### MCP Tools"));

const synthetic = (text: string, extra: object): SDKMessage => ({
  type: "assistant",
  message: {
    id: "a-local-command",
    type: "message",
    role: "assistant",
    model: "<synthetic>",
    content: [{ type: "text", text, citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: null,
      server_tool_use: null,
      service_tier: null,
      inference_geo: null,
      fallback_credit: null,
      iterations: null,
      output_tokens_details: null,
      speed: null,
    },
    container: null,
    context_management: null,
    diagnostics: null,
    stop_details: null,
  },
  parent_tool_use_id: null,
  uuid: "00000000-0000-4000-8000-000000000001",
  session_id: "a-conversation",
  ...extra,
});

const user = (content: string, extra: object): SDKMessage => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
  session_id: "a-conversation",
  ...extra,
});

describe("what the recorder keeps of what a command prints", () => {
  it("keeps of what /context printed its totals and its usage by category, and leaves out the account's MCP tools, skills, agents and memory files", () => {
    const usage = { model: "claude-haiku-5-5", total_tokens: 30_779, categories: [] };

    assert.strictEqual(printedContextKept(printedContext), printedContextCut);
    assert.deepStrictEqual(
      tidied({
        t: 4,
        out: synthetic(printedContext, {
          local_command_source: `<local-command-stdout>${printedContext}</local-command-stdout>`,
          context_usage: { ...usage, mcp_tools: [{ name: "mcp__someones_server__read" }] },
        }),
      }),
      [
        {
          t: 4,
          out: synthetic(printedContextCut, {
            local_command_source: `<local-command-stdout>${printedContextCut}</local-command-stdout>`,
            context_usage: usage,
          }),
        },
      ],
    );
  });

  it("leaves out the summary Claude Code writes as it compacts, and the reports of the hooks that ran after it", () => {
    const hooks =
      ' PostCompact [if [ -f "${HOME-}/.someones-hook.sh" ]; then sh it; fi] completed successfully: {}';

    assert.deepStrictEqual(
      [
        ...tidied({
          t: 5,
          out: user("Summary: the user's e-mail is someone@example.com", { isSynthetic: true }),
        }),
        ...tidied({
          t: 6,
          out: user(`<local-command-stdout>Compacted${hooks}</local-command-stdout>`, {
            isReplay: true,
            local_command_run: { command: "compact", args: "" },
          }),
        }),
      ],
      [
        { t: 5, out: user(summaryLeftOut, { isSynthetic: true }) },
        {
          t: 6,
          out: user("<local-command-stdout>Compacted</local-command-stdout>", {
            isReplay: true,
            local_command_run: { command: "compact", args: "" },
          }),
        },
      ],
    );
  });
});
