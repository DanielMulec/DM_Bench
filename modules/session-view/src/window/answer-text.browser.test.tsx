/**
 * The answer's text as it is drawn, in real Chromium.
 */
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AnswerText } from "./answer-text.tsx";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

const draw = (text: string, arriving: boolean) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(<AnswerText text={text} arriving={arriving} />);
  return container;
};

describe("the answer's text", () => {
  it("draws headings, lists, tables and links, a link opening outside the Window", async () => {
    draw(
      "# Teas\n\n- Sencha\n- Assam\n\n| Tea | Origin |\n|---|---|\n| Sencha | Japan |\n\n[Example](https://example.com)",
      false,
    );

    await expect.element(page.getByRole("heading", { level: 1, name: "Teas" })).toBeVisible();
    expect(page.getByRole("listitem").all()).toHaveLength(2);
    expect(page.getByRole("row").all()).toHaveLength(2);
    await expect.element(page.getByRole("cell", { name: "Japan" })).toBeVisible();
    const link = page.getByRole("link", { name: "Example" });
    await expect.element(link).toHaveAttribute("href", "https://example.com");
    await expect.element(link).toHaveAttribute("target", "_blank");
  });

  it("draws Markdown that has only half arrived as if it were closed, while more is to come", async () => {
    const arriving = draw("Tea is **mostly gree", true);
    await expect.element(page.getByText("mostly gree", { exact: true })).toBeVisible();
    expect(arriving.querySelector("strong")?.textContent).toBe("mostly gree");

    const finished = draw("Tea is **mostly gree", false);
    await expect.element(page.getByText("Tea is **mostly gree")).toBeVisible();
    expect(finished.querySelector("strong")).toBeNull();
  });

  it("cleans HTML and inserts no raw HTML into the page", async () => {
    const drawn = draw(
      'Some <b>kept</b> text. <script>window.leaked = "script"</script>\n\n<img src="missing.png" onerror="window.leaked = \'image\'">\n\n<a href="javascript:window.leaked = \'link\'">a link</a>',
      false,
    );

    await expect.element(page.getByText("kept", { exact: true })).toBeVisible();
    expect(drawn.querySelector("b")?.textContent).toBe("kept");
    expect(drawn.querySelector("script")).toBeNull();
    expect(drawn.querySelector("img")?.getAttribute("onerror")).toBeNull();
    expect(drawn.querySelector("a")?.getAttribute("href") ?? null).toBeNull();
    expect("leaked" in globalThis).toBe(false);
  });
});
