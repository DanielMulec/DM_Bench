/** The prompt Claude Code reads in a Turn, with a message's images, on its own. */
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { SessionItemId } from "@dm-bench/core/shapes";
import { describe, expect, it } from "vite-plus/test";

import { promptOf } from "./prompt.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const first = SessionItemId.make("8f0d3c1e-5b6a-4c2d-9e7f-1a2b3c4d5e6f");
const second = SessionItemId.make("0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d");

const allOf = async (reading: AsyncIterable<SDKUserMessage>) => {
  const read: Array<SDKUserMessage> = [];
  for await (const message of reading) {
    read.push(message);
  }
  return read;
};

describe("the prompt of a Turn", () => {
  it("hands a message's images as image blocks with their bytes in base64, before its text", async () => {
    const prompt = promptOf({
      id: first,
      text: "What is this?",
      images: [{ type: "image/png", bytes: png }],
    });
    prompt.end();

    const [message] = await allOf(prompt.read());

    expect(message).toEqual({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoBAgM=" },
          },
          { type: "text", text: "What is this?" },
        ],
      },
      parent_tool_use_id: null,
      uuid: first,
    });
  });

  it("hands a message of images alone as its image blocks alone, and a message without images as its text", async () => {
    const prompt = promptOf({ id: first, text: " ", images: [{ type: "image/png", bytes: png }] });
    prompt.handIn({ id: second, text: "And this.", images: [] });
    prompt.end();

    const read = await allOf(prompt.read());

    expect(read.map((message) => message.message.content)).toEqual([
      [
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoBAgM=" },
        },
      ],
      "And this.",
    ]);
  });

  it("hands a message sent in while the Turn runs with its images as image blocks before its text", async () => {
    const prompt = promptOf({ id: first, text: "Run the checker.", images: [] });
    prompt.handIn({
      id: second,
      text: "This is what it printed.",
      images: [{ type: "image/png", bytes: png }],
    });
    prompt.end();

    const read = await allOf(prompt.read());

    expect(read.map((message) => [message.uuid, message.message.content])).toEqual([
      [first, "Run the checker."],
      [
        second,
        [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgoBAgM=" },
          },
          { type: "text", text: "This is what it printed." },
        ],
      ],
    ]);
  });

  it("hands every message again to a reading started before Claude Code started, and keeps none once it has", async () => {
    const prompt = promptOf({
      id: first,
      text: "Look.",
      images: [{ type: "image/png", bytes: png }],
    });
    const refused = prompt.read();
    await refused.next();

    const again = prompt.read();
    const handedAgain = await again.next();
    prompt.claudeCodeStarted();
    prompt.handIn({ id: second, text: "Next.", images: [] });
    const next = await again.next();
    prompt.end();

    expect(handedAgain.done === true ? undefined : handedAgain.value.uuid).toBe(first);
    expect(next.done === true ? undefined : next.value.uuid).toBe(second);
    expect(await allOf(prompt.read())).toEqual([]);
  });
});
