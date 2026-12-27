/**
 * The answer's text as it is drawn, in real Chromium.
 */
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { text as uiText } from "@dm-bench/core/texts";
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

// Draws the answer again in the same place, as more of its text has arrived.
const redraw = (text: string, arriving: boolean) => {
  root?.render(<AnswerText text={text} arriving={arriving} />);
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

  it("draws a link whose target is defined in another block of the answer", async () => {
    draw(
      "Read [the guide][guide] first.\n\nThen ask.\n\n[guide]: https://example.com/guide",
      false,
    );

    await expect
      .element(page.getByRole("link", { name: "the guide" }))
      .toHaveAttribute("href", "https://example.com/guide");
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

  it("draws a finished block once: text that arrives after it changes nothing in it", async () => {
    const code = "```ts\nconst cups = 2;\n```";
    const drawn = draw(code, true);
    await expect.element(page.getByText("const")).toBeVisible();
    const block = drawn.querySelector("pre");
    const changes: Array<MutationRecord> = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    if (block !== null) {
      observer.observe(block, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }

    redraw(`${code}\n\nTea is`, true);
    await expect.element(page.getByText("Tea is")).toBeVisible();
    redraw(`${code}\n\nTea is warm.\n\n- Sencha`, true);
    await expect.element(page.getByText("Sencha")).toBeVisible();
    redraw(`${code}\n\nTea is warm.\n\n- Sencha\n- Assam`, false);
    await expect.element(page.getByText("Assam")).toBeVisible();

    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(drawn.querySelector("pre")).toBe(block);
    expect(block?.textContent).toBe("const cups = 2;");
    expect(changes).toEqual([]);
  });

  it("keeps a single line break as a line break, as the Harness's terminal shows it", async () => {
    const drawn = draw("Apple\nMango\nBlueberry", false);

    await expect.element(page.getByText(/Apple/u)).toBeVisible();
    expect(drawn.querySelectorAll("p")).toHaveLength(1);
    expect(drawn.querySelectorAll("p br")).toHaveLength(2);
    expect(drawn.querySelector("p")?.innerText).toBe("Apple\nMango\nBlueberry");
  });

  it("draws a quote as a quote and code in the text as code", async () => {
    const drawn = draw("> Quoted words\n\nRun `ls -a` first.", false);

    await expect.element(page.getByText("Quoted words")).toBeVisible();
    expect(drawn.querySelector("blockquote")?.textContent?.trim()).toBe("Quoted words");
    expect(drawn.querySelector("p code")?.textContent).toBe("ls -a");
  });

  it("offers a copy button on a block of code", async () => {
    draw("```sh\nls -a\n```", false);

    await expect
      .element(page.getByRole("button", { name: uiText("session.copy") }))
      .toBeInTheDocument();
  });
});
