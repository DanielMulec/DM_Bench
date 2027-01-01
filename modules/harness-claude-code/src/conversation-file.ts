import { Duration, Effect, Option, Schema } from "effect";
import { constants } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";

export const tailReads = [16 * 1024, 2 * 1024 * 1024, 32 * 1024 * 1024] as const;

export const readLimit = Duration.seconds(2);

export interface TailRead {
  readonly lines: ReadonlyArray<string>;
  readonly wholeFile: boolean;
}

export type TailReader = (file: string, maxBytes: number) => Promise<TailRead>;

const bytesOf = async (handle: FileHandle, from: number, upTo: number): Promise<Buffer> =>
  from < upTo
    ? buffer(handle.createReadStream({ start: from, end: upTo - 1, autoClose: false }))
    : Buffer.alloc(0);

const wholeLinesIn = (text: string, beginsMidLine: boolean): ReadonlyArray<string> => {
  const from = beginsMidLine ? text.indexOf("\n") + 1 : 0;
  const upTo = text.lastIndexOf("\n");
  return upTo < from ? [] : text.slice(from, upTo).split("\n");
};

export const readTailFromDisk: TailReader = async (file, maxBytes) => {
  // A pipe in the file's place holds an open for a read until a writer comes, unless it does not
  // wait (#96, open(2) on `O_NONBLOCK`).
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new Error(`${file} is no file.`);
    }
    const wholeFile = stats.size <= maxBytes;
    const bytes = await bytesOf(handle, wholeFile ? 0 : stats.size - maxBytes, stats.size);
    // A file that shrank during the first read is left to the wider read after it (#96).
    const shrankMeanwhile = !wholeFile && bytes.length < maxBytes;
    return shrankMeanwhile && maxBytes === tailReads[0]
      ? { lines: [], wholeFile }
      : { lines: wholeLinesIn(bytes.toString("utf8"), !wholeFile), wholeFile };
  } finally {
    await handle.close();
  }
};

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
export type ConversationLine = typeof ConversationLine.Type;

export const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(ConversationLine));

// Claude Code writes these for the user's interrupt, the longer one after it refused the tool calls
// that were still open, which it answers in the words of `toolCallRefused` (#96).
const interrupted = "[Request interrupted by user]";
const interruptedForToolUse = "[Request interrupted by user for tool use]";
const toolCallRefused = "The user doesn't want to proceed with this tool use.";

const holdsText = (text: string) =>
  Schema.is(Schema.Struct({ type: Schema.Literal("text"), text: Schema.Literal(text) }));
const isInterrupted = holdsText(interrupted);
const isInterruptedForToolUse = holdsText(interruptedForToolUse);
const isToolCallRefused = Schema.is(
  Schema.Struct({
    type: Schema.Literal("tool_result"),
    is_error: Schema.Literal(true),
    content: Schema.String.check(Schema.isStartingWith(toolCallRefused)),
  }),
);

type InterruptLineKind = "interrupt" | "interruptForToolUse" | "toolCallsRefused" | "other";

const interruptLineKindOf = ({ message, type }: ConversationLine): InterruptLineKind => {
  const blocks: ReadonlyArray<unknown> =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;
  if (type === "assistant" || blocks.length === 0) {
    return "other";
  }
  if (blocks.every(isToolCallRefused)) {
    return "toolCallsRefused";
  }
  if (!blocks.every((block) => isInterrupted(block) || isInterruptedForToolUse(block))) {
    return "other";
  }
  return blocks.some(isInterruptedForToolUse) ? "interruptForToolUse" : "interrupt";
};

export const onlyInterrupted = (messages: ReadonlyArray<ConversationLine>): boolean => {
  const kinds = messages.map(interruptLineKindOf);
  return (
    !kinds.includes("other") &&
    kinds.lastIndexOf("toolCallsRefused") <= kinds.lastIndexOf("interruptForToolUse")
  );
};
