/**
 * An ask of Claude Code's about a tool that is given up, or that the Turn's end overtakes, in
 * the step between the moment its tool call's message is read and the moment its Harness
 * Request would open. A real Agent SDK gives no hold on that step, so the tool call's message
 * is read here at a moment the test chooses.
 */
import type { HarnessReport } from "@dm-bench/core/host";
import { Allow, SessionItemId } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";

import { answerRequests, WaitingRequests } from "./requests.ts";
import { Translation } from "./translation.ts";

const withdrawn = {
  behavior: "deny" as const,
  message: "The request was withdrawn before the user answered.",
};

/**
 * Claude Code asks about a Write whose tool call's message is read when `read` settles, and
 * `between` runs right after the request's wait saw that message read.
 */
const askedAsTheToolCallIsRead = async (
  between: (waiting: WaitingRequests, abort: AbortController) => void,
) => {
  const translation = new Translation("a-message", false, [], () => 0);
  const read = Promise.withResolvers<void>();
  const waiting = new WaitingRequests();
  const reports: Array<HarnessReport> = [];
  const abort = new AbortController();
  const canUseTool = answerRequests(
    {
      toolCallRead: () => read.promise,
      requestOpened: (ask) => translation.requestOpened(ask),
      requestClosed: (toolUseId, answer) => translation.requestClosed(toolUseId, answer),
    },
    waiting,
    (report) => reports.push(report),
  );
  const answered = canUseTool(
    "Write",
    { file_path: "/scratch/work/notes.txt", content: "hi" },
    { signal: abort.signal, toolUseID: "toolu_the_write", requestId: "the-ask" },
  );
  void read.promise.then(() => between(waiting, abort));
  read.resolve();
  return { answer: await answered, reports };
};

describe("an ask that is given up as its Harness Request would open", () => {
  it("is withdrawn and never reported when Claude Code gives the ask up", async () => {
    const { answer, reports } = await askedAsTheToolCallIsRead((_waiting, abort) => abort.abort());

    assert.deepStrictEqual(answer, withdrawn);
    assert.deepStrictEqual(reports, []);
  });

  it("is withdrawn and never reported when the Turn ends", async () => {
    const { answer, reports } = await askedAsTheToolCallIsRead((waiting) => waiting.abandonAll());

    assert.deepStrictEqual(answer, withdrawn);
    assert.deepStrictEqual(reports, []);
  });
});

describe("the answers a stream's Harness Requests take", () => {
  it("are taken while the request waits, and never after the stream's end", async () => {
    const waiting = new WaitingRequests();
    const abort = new AbortController();
    const id = SessionItemId.make("a-request");
    const later = SessionItemId.make("a-later-request");
    const answered = waiting.wait(id, () => true, abort.signal);

    const whileItWaits = waiting.takes(id, new Allow({}));
    waiting.answer(id, new Allow({}));
    const left = waiting.wait(later, () => true, abort.signal);
    waiting.abandonAll();
    const askedAfterTheEnd = waiting.wait(id, () => true, abort.signal);

    assert.isTrue(whileItWaits);
    assert.deepStrictEqual(await answered, new Allow({}));
    assert.isNull(await left);
    assert.isNull(await askedAfterTheEnd);
    assert.isFalse(waiting.takes(later, new Allow({})));
    assert.isFalse(waiting.takes(id, new Allow({})));
  });

  it("are not taken once the Turn was stopped, also by a request that still waits", async () => {
    const waiting = new WaitingRequests();
    const abort = new AbortController();
    const id = SessionItemId.make("a-request");
    const answered = waiting.wait(id, () => true, abort.signal);

    waiting.stopAnswering();
    const afterTheStop = waiting.takes(id, new Allow({}));
    waiting.answer(id, new Allow({}));
    waiting.abandonAll();

    assert.isFalse(afterTheStop);
    assert.isNull(await answered);
  });
});
