/**
 * The Message Scroller as it is drawn, in real Chromium: where it stands as its content grows,
 * the button that leads back to the end, and following again when asked to.
 */
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { MessageScroller } from "./message-scroller.tsx";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

// The words this library is handed, which hold no text of their own.
const latest = "Latest";
const listName = "Rows";
const rowText = (index: number) => `Row ${index}`;

// The list with that many rows of 40 px, 200 px high unless told otherwise; the library's own
// styles are not loaded here, so the list's height and scrolling are set on it directly.
const render = (rows: number, followKey = 0, height = 200) => {
  root?.render(
    <MessageScroller
      aria-label={listName}
      jumpLabel={latest}
      followKey={followKey}
      style={{ height, overflowY: "auto" }}
    >
      {Array.from({ length: rows }, (_, index) => (
        <p key={index} style={{ height: 40, margin: 0 }}>
          {rowText(index)}
        </p>
      ))}
    </MessageScroller>,
  );
};

const draw = (rows: number) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  render(rows);
  return container;
};

const listIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-slot=message-scroller]");

// How far the list stands from its end, once it is drawn and scrolls.
const fromTheEnd = (container: HTMLElement) => {
  const list = listIn(container);
  return list === null || list.scrollHeight <= list.clientHeight
    ? Number.POSITIVE_INFINITY
    : list.scrollHeight - list.scrollTop - list.clientHeight;
};

const scrollTo = (container: HTMLElement, top: number) => {
  const list = listIn(container);
  if (list !== null) {
    list.scrollTop = top;
    list.dispatchEvent(new Event("scroll"));
  }
};

// The button that leads back, while it shows.
const jumpIn = () => page.getByRole("button", { name: latest });

describe("the Message Scroller", () => {
  it("opens at its end, shows the button that leads back once scrolled well away, and the button puts the list at its end and hands it the focus", async () => {
    const container = draw(30);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    expect(jumpIn().query()).toBeNull();

    scrollTo(container, 0);

    await expect.element(jumpIn()).toBeVisible();
    await jumpIn().click();
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    await expect.poll(() => jumpIn().query()).toBeNull();
    expect(document.activeElement).toBe(listIn(container));
  });

  it("shows the button once content that grows below the user takes the end out of reach, and stays where the user reads", async () => {
    const container = draw(30);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    const list = listIn(container);
    scrollTo(container, (list?.scrollTop ?? 0) - 40);
    const reading = list?.scrollTop;
    expect(jumpIn().query()).toBeNull();

    render(40);

    await expect.element(jumpIn()).toBeVisible();
    expect(list?.scrollTop).toBe(reading);
  });

  it("puts the list at its end and follows it again when asked to, from wherever the user was", async () => {
    const container = draw(30);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    scrollTo(container, 0);
    await expect.element(jumpIn()).toBeVisible();

    render(30, 1);

    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    render(36, 1);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    expect(jumpIn().query()).toBeNull();
  });

  it("puts the list at its end when asked to as the list grows shorter, as when a card takes the place below it, and follows the end while it shrinks further", async () => {
    const container = draw(30);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    scrollTo(container, 0);
    await expect.element(jumpIn()).toBeVisible();

    render(30, 1, 120);

    await expect.poll(() => listIn(container)?.clientHeight).toBe(120);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    render(30, 1, 80);
    await expect.poll(() => listIn(container)?.clientHeight).toBe(80);
    await expect.poll(() => fromTheEnd(container)).toBeLessThan(2);
    expect(jumpIn().query()).toBeNull();
  });
});
