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

  it("answers that nothing was copied, takes its field away and hands the focus back when the old way throws", async () => {
    const askedBy = document.createElement("button");
    document.body.append(askedBy);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new DOMException("Write permission denied.", "NotAllowedError"),
    );
    const execCommand = vi.spyOn(document, "execCommand").mockImplementation(() => {
      throw new TypeError("No copying here");
    });

    await expect(copyText("Some text", askedBy)).resolves.toBe(false);

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(askedBy);
  });
});
