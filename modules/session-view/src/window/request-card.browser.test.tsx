/**
 * A permission's card as it is drawn, in real Chromium: what the tool would write or run shows
 * in the block of code under what it was asked, once.
 */
import {
  HarnessRequest,
  Permission,
  SessionItem,
  SessionItemId,
  TurnId,
} from "@dm-bench/core/shapes";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RequestCard } from "./request-card.tsx";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

// A permission about the tool call, asking `asked`, with its detail.
const permissionOf = (tool: string, asked: string, detail: string | null) =>
  new Permission({
    tool,
    asked,
    detail,
    toolCall: SessionItemId.make("a-tool-call"),
    sentence: null,
    reason: null,
    blockedPath: null,
    answer: null,
  });

const draw = (permission: Permission) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(
    <RequestCard
      item={
        new SessionItem({
          id: SessionItemId.make("a-request"),
          rawId: null,
          turnId: TurnId.make("a-turn"),
          closing: null,
          position: 1,
          subagent: null,
          content: new HarnessRequest({ request: permission }),
        })
      }
      request={permission}
      subagentTask={null}
      waiting={1}
      busy={false}
      onAnswer={() => {}}
      onStop={() => {}}
    />,
  );
  return container;
};

// What the card shows of what the tool was asked: the line above the block, and the block.
const previewOf = (container: HTMLElement) => {
  const block = container.querySelector("pre");
  return {
    asked: block?.previousElementSibling?.textContent ?? null,
    block: block?.textContent ?? null,
  };
};

describe("a permission's card", () => {
  it("shows what a file write would put in the file in the block, under the file's path", async () => {
    const container = draw(permissionOf("Write", "/work/notes.txt", "first line\nsecond line"));

    await expect.poll(() => previewOf(container).block).toBe("first line\nsecond line");
    expect(previewOf(container).asked).toBe("/work/notes.txt");
  });

  it("shows a command that its detail repeats once, in the block", async () => {
    const container = draw(permissionOf("Bash", "git status", "git status"));

    await expect.poll(() => previewOf(container).block).toBe("git status");
    expect(previewOf(container).asked).toBeNull();
  });

  it("shows what was asked in the block when the permission has no detail", async () => {
    const container = draw(permissionOf("WebFetch", "https://example.com", null));

    await expect.poll(() => previewOf(container).block).toBe("https://example.com");
    expect(previewOf(container).asked).toBeNull();
  });
});
