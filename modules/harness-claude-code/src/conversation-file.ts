// The file Claude Code keeps a conversation in, read in its end as T3 Code reads it (#96,
// `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16033-16160`).
import { Duration, Effect, Option, Schema } from "effect";
import { constants } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { ClaudeMessageId } from "./uuid.ts";

/** How much of the file's end is read first, then wider, each only when the read before decided nothing. */
export const tailReads = [16 * 1024, 2 * 1024 * 1024, 32 * 1024 * 1024] as const;

/** How long a look at the file is given, well inside the Core's limit on the answer of `takesTurn`. */
export const readLimit = Duration.seconds(2);

/** The whole lines of at most `maxBytes` of a file's end, and whether they are the whole file. */
export interface TailRead {
  readonly lines: ReadonlyArray<string>;
  readonly wholeFile: boolean;
}

/** How the end of a conversation's file is read; it fails where the file cannot be read. */
export type TailReader = (file: string, maxBytes: number) => Promise<TailRead>;

export const readTailFromDisk: TailReader = async (file, maxBytes) => {
  // A pipe in the file's place holds an open for a read until a writer comes, unless it does not
  // wait (#96, open(2) on `O_NONBLOCK`).
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error(`${file} is no file.`);
    }
    const start = Math.max(0, info.size - maxBytes);
    const buffer = Buffer.alloc(info.size - start);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.length - filled,
        start + filled,
      );
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    // A short first read can miss a later reported message, and a cut read starts mid-line (#96,
    // `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16125-16137`).
    if (start > 0 && maxBytes === tailReads[0] && filled !== maxBytes) {
      return { lines: [], wholeFile: false };
    }
    const lines = buffer.subarray(0, filled).toString("utf8").split("\n");
    lines.pop();
    if (start > 0) {
      lines.shift();
    }
    return { lines, wholeFile: start === 0 };
  } finally {
    await handle.close();
  }
};

/**
 * What `decide` tells of the end of `file`, read wider each time it tells undefined, as far as the
 * widest of `tailReads` or the whole file; it fails where the file cannot be read.
 */
export const widestRead = <A>(
  file: string,
  readTail: TailReader,
  decide: (read: TailRead) => A | undefined,
) =>
  Effect.gen(function* () {
    for (const maxBytes of tailReads) {
      const read = yield* Effect.tryPromise(() => readTail(file, maxBytes));
      const decided = decide(read);
      if (decided !== undefined || read.wholeFile) {
        return decided;
      }
    }
    return undefined;
  });

/** The newest `<conversationId>.jsonl` among the folders of `projects`, by its time of change. */
export const newestFileOf = (projects: string, conversationId: string) =>
  Effect.promise(async () => {
    const entries = await readdir(projects, { withFileTypes: true }).catch(() => []);
    let newest: { readonly file: string; readonly changed: number } | undefined;
    for (const entry of entries) {
      if (entry.isFile()) {
        continue;
      }
      const file = join(projects, entry.name, `${conversationId}.jsonl`);
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile() === true && (newest === undefined || info.mtimeMs > newest.changed)) {
        newest = { file, changed: info.mtimeMs };
      }
    }
    return newest?.file;
  });

/** `look`, or `otherwise` with `warning` logged where it takes longer than `readLimit`. */
export const withinTheReadLimit = <A>(
  look: Effect.Effect<A>,
  otherwise: A,
  warning: string,
  conversation: string,
): Effect.Effect<A> =>
  look.pipe(
    Effect.timeoutOption(readLimit),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.as(Effect.logWarning(warning, { conversation }), otherwise),
        onSome: Effect.succeed,
      }),
    ),
  );

const lineFlags = {
  isSidechain: Schema.optionalKey(Schema.Unknown),
  isMeta: Schema.optionalKey(Schema.Unknown),
  isCompactSummary: Schema.optionalKey(Schema.Unknown),
};

const ConversationLine = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("user"),
    uuid: Schema.String,
    message: Schema.Struct({
      content: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]),
    }),
    ...lineFlags,
  }),
  Schema.Struct({
    type: Schema.Literal("assistant"),
    uuid: Schema.String,
    message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
    ...lineFlags,
  }),
]);
/** A message of the user's or the assistant's, as a line of the file holds it. */
export type ConversationLine = typeof ConversationLine.Type;

export const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(ConversationLine));

// Claude Code's own words for a user's interrupt, and for a tool call it then refused, which a
// resume leaves behind (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1458-1497`).
const interruptedForToolUse = "[Request interrupted by user for tool use]";

const InterruptNote = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.Literals(["[Request interrupted by user]", interruptedForToolUse]),
});
const isInterruptNote = Schema.is(InterruptNote);

const RefusedToolUse = Schema.Struct({
  type: Schema.Literal("tool_result"),
  is_error: Schema.Literal(true),
  content: Schema.String.check(
    Schema.makeFilter((content: string) =>
      content.startsWith("The user doesn't want to proceed with this tool use."),
    ),
  ),
});
const isRefusedToolUse = Schema.is(RefusedToolUse);

/** How many of `messages` come before the notes of an interrupt they end with. */
export const beforeTrailingInterrupts = (messages: ReadonlyArray<ConversationLine>): number => {
  let end = messages.length;
  let toolInterrupted = false;
  for (let message = messages[end - 1]; message?.type === "user"; message = messages[end - 1]) {
    const { content } = message.message;
    const blocks: ReadonlyArray<unknown> =
      typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (blocks.length === 0) {
      break;
    }
    if (blocks.every(isInterruptNote)) {
      toolInterrupted ||= blocks.some(
        (block) => isInterruptNote(block) && block.text === interruptedForToolUse,
      );
    } else if (!toolInterrupted || !blocks.every(isRefusedToolUse)) {
      break;
    }
    end -= 1;
  }
  return end;
};

const ChainLine = Schema.Struct({
  uuid: Schema.String,
  parentUuid: Schema.optionalKey(Schema.NullOr(Schema.String)),
  isSidechain: Schema.optionalKey(Schema.Unknown),
});
const decodeChainLine = Schema.decodeUnknownOption(Schema.fromJsonString(ChainLine));
const isMessageId = Schema.is(ClaudeMessageId);

interface Link {
  readonly parent: string | null;
  readonly message: ConversationLine | undefined;
}

const linksOf = (lines: ReadonlyArray<string>) => {
  const decoded = lines.flatMap((text) => {
    const line = Option.getOrUndefined(decodeChainLine(text));
    return line === undefined || line.isSidechain === true
      ? []
      : [{ line, message: Option.getOrUndefined(decodeLine(text)) }];
  });
  const hasLinks = decoded.some(({ line }) => line.parentUuid !== undefined);
  const links = new Map<string, Link>();
  let previous: string | null = null;
  let last: string | undefined;
  for (const { line, message } of decoded) {
    links.set(line.uuid, {
      parent: line.parentUuid !== undefined ? line.parentUuid : hasLinks ? null : previous,
      message,
    });
    previous = line.uuid;
    if (message !== undefined && message.isMeta !== true) {
      last = line.uuid;
    }
  }
  return { links, last };
};

const chainEndingAt = (links: ReadonlyMap<string, Link>, last: string) => {
  const backwards: Array<ConversationLine> = [];
  const visited = new Set<string>();
  for (let at: string | null = last; at !== null && !visited.has(at);) {
    visited.add(at);
    const link = links.get(at);
    if (link === undefined) {
      return { chain: backwards.toReversed(), cut: true };
    }
    if (link.message !== undefined && link.message.isMeta !== true) {
      backwards.push(link.message);
    }
    at = link.parent;
  }
  return { chain: backwards.toReversed(), cut: false };
};

// The history T3 Code places a resume in is the chain the Agent SDK follows by `parentUuid` from
// the last message, summaries of a compaction in it and meta lines not (#96, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:1504-1512`,
// `:1836-1864`); undefined where a wider read is needed to tell.
const placeIn = (lines: ReadonlyArray<string>, wholeFile: boolean): string | null | undefined => {
  const { links, last } = linksOf(lines);
  if (last === undefined) {
    return wholeFile ? null : undefined;
  }
  const { chain, cut } = chainEndingAt(links, last);
  const end = beforeTrailingInterrupts(chain);
  if (end === 0) {
    return cut && !wholeFile ? undefined : null;
  }
  const place = end === chain.length ? undefined : chain[end - 1]?.uuid;
  return place !== undefined && isMessageId(place) ? place : null;
};

/**
 * Where a new process of the conversation in `file` resumes so that it has all of it: at the last
 * message before the notes of an interrupt its chain ends with, else at its end, as null.
 */
export const resumePlaceOf = (
  file: string,
  readTail: TailReader,
  conversation: string,
): Effect.Effect<string | null> =>
  withinTheReadLimit(
    widestRead(file, readTail, (read) => placeIn(read.lines, read.wholeFile)).pipe(
      Effect.map((place) => place ?? null),
      Effect.orElseSucceed(() => null),
    ),
    null,
    "Claude Code's conversation file was not read within the limit; the new process resumes at the conversation's end.",
    conversation,
  );
