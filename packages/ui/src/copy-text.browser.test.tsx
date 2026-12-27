/**
 * Copying text in real Chromium, where the page is a secure context.
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { copyText } from "./copy-text.ts";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("copyText", () => {
  it("copies the old way before it returns when the clipboard API throws at once", async () => {
    const askedBy = document.createElement("button");
    document.body.append(askedBy);
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(() => {
      throw new TypeError("No clipboard here");
    });
    const execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);

    const copying = copyText("Some text", askedBy);

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.activeElement).toBe(askedBy);
    await expect(copying).resolves.toBe(true);
  });
});
