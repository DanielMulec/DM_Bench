import { SessionId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import { hostIdOf, startSessions } from "../../test-support/asking-the-host.ts";
import { loseConnection } from "../../test-support/lost-connections.ts";
import type { FileChanges } from "../../test-support/repositories.ts";
import { answerArriving } from "../../test-support/saved-sessions.ts";
import {
  renamedByHost,
  playUntilIn,
  setAsRecorded,
  turnChangingFiles,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import { startHost } from "../../test-support/stand-in-shell.ts";
import {
  addressOf,
  answerIn,
  changesCardIn,
  expectSwitchShows,
  messageBoxIn,
  notificationsSwitchIn,
  openSettingsIn,
  openWindow,
  panelIn,
  panelPartsOf,
  regionIn,
  rowOfProject,
  sendIn,
  sessionIdIn,
  site,
} from "../../test-support/window-page.ts";

const fileRowsOf = (all: (selector: string) => ReadonlyArray<Element>, files: string) =>
  all(`section[aria-label="${files}"] li`).map((row) => row.textContent);

describe("the card of the files a Turn changed", () => {
  it("shows the files under the answer: four, then Show 2 more and Show less, with Show changes", async () => {
    const { all, window } = await turnChangingFiles(
      {
        "src/app.ts": "one\ntwo\nthree\n",
        "README.md": "# App\n",
        "old/notes.txt": "a\nb\nc\n",
      },
      {
        write: {
          "src/app.ts": "one\n2\nthree\nfour\n",
          "src/new-module.ts": "export const x = 1;\nexport const y = 2;\n",
          "docs/guide.md": "# Guide\n",
          "z-last.txt": "z\n",
        },
        binary: ["assets/logo.png"],
        remove: ["old/notes.txt"],
      },
    );
    const head = "6 files changed";
    const card = changesCardIn(window, head);

    await expect.element(card).toBeVisible();
    await expect.element(answerIn(window)).toBeVisible();
    await expect
      .poll(() => fileRowsOf(all, head))
      .toEqual([
        "assets/logo.pngnewbinary",
        "docs/guide.mdnew+1",
        "old/notes.txtdeleted−3",
        "src/app.ts+2−1",
      ]);
    expect(all(`section[aria-label="${head}"] > div`)[0]?.textContent).toBe(
      `${head}+6−4${text("session.changes.show")}`,
    );
    expect(all("[data-turn]").at(-1)?.lastElementChild?.getAttribute("aria-label")).toBe(head);

    await card
      .getByRole("button", { name: text("session.changes.showMore", { count: "2" }) })
      .click();
    await expect
      .poll(() => fileRowsOf(all, head))
      .toEqual([
        "assets/logo.pngnewbinary",
        "docs/guide.mdnew+1",
        "old/notes.txtdeleted−3",
        "src/app.ts+2−1",
        "src/new-module.tsnew+2",
        "z-last.txtnew+1",
      ]);
    await card.getByRole("button", { name: text("session.changes.showLess") }).click();
    await expect.poll(() => fileRowsOf(all, head).length).toBe(4);
  });

  it("is there again after a reload", async () => {
    const { all, reload, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );
    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();

    await reload();

    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();
    await expect.poll(() => fileRowsOf(all, "1 file changed")).toEqual(["a.txt+1"]);
  });

  it("ends the card of a Turn that changed more files than its list holds with how many it does not list", async () => {
    const written = Object.fromEntries(
      Array.from({ length: 203 }, (_, at) => [`f${String(at).padStart(3, "0")}.txt`, "x\n"]),
    );
    const { all, window } = await turnChangingFiles({ "a.txt": "a\n" }, { write: written });
    const head = "203 files changed";
    const card = changesCardIn(window, head);

    const lastLine = () => all(`section[aria-label="${head}"] > *`).at(-1)?.textContent;
    const notListed = text("session.changes.notListed", { count: "3" });

    await expect.element(card).toBeVisible();
    await expect.poll(lastLine).toBe(notListed);
    await card
      .getByRole("button", { name: text("session.changes.showMore", { count: "196" }) })
      .click();
    await expect
      .poll(() => [fileRowsOf(all, head).length, fileRowsOf(all, head).at(-1), lastLine()])
      .toEqual([200, "f199.txtnew+1", notListed]);
  });

  it("shows the card of a Turn the Host's stop cut once the Host is back", async () => {
    const folder = await commands.makeRepository({ "a.txt": "a\n" });
    const host = await startHost();
    const [session] = await startSessions(host, [folder]);
    const sessionId = () => session?.id ?? SessionId.make("");
    const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900);
    await expect.element(messageBoxIn(opened.window)).toBeVisible();
    await setAsRecorded(host, sessionId(), opened.window);
    await sendIn(opened.window, await commands.recordedMessage());
    await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    await commands.changeRepository(folder, { write: { "a.txt": "a\nb\n" } });
    await playUntilIn(host, sessionId)(answerArriving);

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const again = openWindow("", 900);

    await expect.element(regionIn(again.window).getByText(text("session.turn.cut"))).toBeVisible();
    await expect.element(changesCardIn(again.window, "1 file changed")).toBeVisible();
    await expect.poll(() => fileRowsOf(again.all, "1 file changed")).toEqual(["a.txt+1"]);
  });

  it("lists the files the user edited between two Turns on the next Turn's card, with their lines in the diff panel, and leaves the card of the Turn before as it was", async () => {
    const { all, folder, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
      { recording: secondTurn },
    );
    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();

    await commands.changeRepository(folder, {
      write: { "a.txt": "a\nb\nmine\n", "notes.md": "# Mine\n" },
    });
    const [, second = ""] = await commands.recordedMessages(secondTurn);
    await sendIn(window, second);
    await playUntil((saved) => (saved.turns[1]?.changes ?? null) !== null);

    const card = changesCardIn(window, "2 files changed");
    await expect.element(card).toBeVisible();
    await expect
      .poll(() => fileRowsOf(all, "2 files changed"))
      .toEqual(["a.txt+1", "notes.mdnew+1"]);
    expect(fileRowsOf(all, "1 file changed")).toEqual(["a.txt+1"]);
    await card.getByRole("button", { name: text("session.changes.show") }).click();
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2 b", "3+mine"]);
    await expect.poll(() => panelLinesOf(all, "notes.md")).toEqual(["1+# Mine"]);
  });

  it("shows no card under a Turn that changed nothing", async () => {
    const { reload, window } = await turnChangingFiles({ "a.txt": "a\n" }, {});

    await reload();

    await expect.element(answerIn(window)).toBeVisible();
    await expect.element(changesCardIn(window, /files? changed/u)).not.toBeInTheDocument();
  });
});

const panelLinesOf = (all: (selector: string) => ReadonlyArray<Element>, path: string) =>
  all(`aside [data-file="${path}"] [data-slot=diff-line]`).map((line) =>
    line.textContent.replaceAll(/\s+/gu, " ").trim(),
  );

const edges = (element: Element | null | undefined) => {
  const box = element?.getBoundingClientRect();
  return [box?.top, box?.bottom];
};

const numberedLines = (count: number, word: string) =>
  Array.from({ length: count }, (_, at) => `${word} ${at + 1}\n`).join("");

describe("the diff panel", () => {
  it("Show changes opens it beside the conversation with every file's part open, each with its lines and numbers; it closes from its own control and the conversation stays as it was", async () => {
    const { all, items, window } = await turnChangingFiles(
      { "src/app.ts": "one\ntwo\nthree\n", "old.txt": "gone\n" },
      { write: { "src/app.ts": "one\n2\nthree\n", "new.md": "# New\n" }, remove: ["old.txt"] },
    );
    await expect.element(changesCardIn(window, "3 files changed")).toBeVisible();
    const before = items();

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect.element(panelIn(window)).toBeVisible();
    await expect
      .poll(() =>
        all("aside [data-file]").map(
          (part) =>
            `${part.getAttribute("data-file")} ${part.querySelector("[data-slot=line-counts]")?.textContent}`,
        ),
      )
      .toEqual(["new.md +1", "old.txt −1", "src/app.ts +1−1"]);
    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["new.md true", "old.txt true", "src/app.ts true"]);
    await expect
      .poll(() => panelLinesOf(all, "src/app.ts"))
      .toEqual(["1 one", "2−two", "2+2", "3 three"]);
    await expect.poll(() => panelLinesOf(all, "old.txt")).toEqual(["1−gone"]);
    await expect.poll(() => panelLinesOf(all, "new.md")).toEqual(["1+# New"]);
    await expect.poll(() => edges(all("aside h2")[0]?.parentElement)).toEqual([0, 48]);
    expect(edges(all("header")[0])).toEqual([0, 48]);

    await panelIn(window)
      .getByRole("button", { name: text("session.changes.close") })
      .click();

    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.poll(items).toEqual(before);
    await expect.element(answerIn(window)).toBeVisible();
  });

  it("a click on a file in the card opens it with that file first and open and the others folded; a part folds and opens from its head, and a long part shows 90 lines and the rest on its control", async () => {
    const { all, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n", "long.txt": numberedLines(120, "line"), "z.txt": "z\n" } },
    );

    await changesCardIn(window, "3 files changed")
      .getByRole("button", { name: /^long\.txt/u })
      .click();

    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt true", "a.txt false", "z.txt false"]);
    await expect.poll(() => panelLinesOf(all, "long.txt").length).toBe(90);
    await panelIn(window)
      .getByRole("button", { name: text("session.diff.showAll", { lines: "120" }) })
      .click();
    await expect.poll(() => panelLinesOf(all, "long.txt").at(-1)).toBe("120+line 120");
    expect(panelLinesOf(all, "long.txt")).toHaveLength(120);

    await panelIn(window)
      .getByRole("button", { name: /^long\.txt/u })
      .click();
    await panelIn(window)
      .getByRole("button", { name: /^a\.txt/u })
      .click();

    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt false", "a.txt true", "z.txt false"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
    expect(panelLinesOf(all, "long.txt")).toEqual([]);

    await changesCardIn(window, "3 files changed")
      .getByRole("button", { name: /^long\.txt/u })
      .click();
    await expect
      .poll(() => panelPartsOf(all))
      .toEqual(["long.txt true", "a.txt false", "z.txt false"]);
  });

  it("shows the files of the card, and none that a pull during the Turn brought in", async () => {
    const { all, folder, window } = await turnChangingFiles(
      { "a.txt": "a\n", "b.txt": "b\n" },
      { write: { "a.txt": "theirs\na\nmine\n", "mine.txt": "mine\n" } },
      {
        pulled: {
          write: { "a.txt": "theirs\na\n", "b.txt": "theirs\n", "theirs.txt": "theirs\n" },
        },
      },
    );
    expect(await commands.filesIn(folder)).toContain("theirs.txt");
    const head = "2 files changed";
    await expect.element(changesCardIn(window, head)).toBeVisible();
    await expect.poll(() => fileRowsOf(all, head)).toEqual(["a.txt+2", "mine.txtnew+1"]);

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true", "mine.txt true"]);
    await expect.poll(() => panelLinesOf(all, "mine.txt")).toEqual(["1+mine"]);
  });

  it("says so in place for a binary file and a file the Host cut, and in the panel's place when the changes are no longer available, and Try again asks the Host again", async () => {
    const { all, folder, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "many.txt": numberedLines(2100, "row") }, binary: ["logo.png"] },
    );
    const refs = await commands.removeSnapshots(folder);

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect
      .element(panelIn(window).getByText(text("session.changes.unavailable")))
      .toBeVisible();
    await commands.restoreSnapshots(folder, refs);
    await panelIn(window)
      .getByRole("button", { name: text("session.changes.tryAgain") })
      .click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["logo.png true", "many.txt true"]);
    await expect
      .element(panelIn(window).getByText(text("session.changes.binaryFile")))
      .toBeVisible();
    await expect.element(panelIn(window).getByText(text("session.changes.cutFile"))).toBeVisible();
    await panelIn(window)
      .getByRole("button", { name: text("session.diff.showAll", { lines: "2000" }) })
      .click();
    await expect.poll(() => panelLinesOf(all, "many.txt").length).toBe(2000);
  });

  it("stays as it is while a Turn runs in the Session", async () => {
    const { all, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n", "b.txt": "b\n" } },
      { recording: secondTurn },
    );
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^b\.txt/u })
      .click();
    await panelIn(window)
      .getByRole("button", { name: /^a\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);

    const [, second = ""] = await commands.recordedMessages(secondTurn);
    await sendIn(window, second);
    await expect.poll(() => all("[data-state=running]").length).toBe(1);
    expect(panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((ended) => ended.end !== null),
    );
    await expect.poll(() => all("[data-turn][data-state=ended]").length).toBe(2);

    expect(panelPartsOf(all)).toEqual(["b.txt true", "a.txt true"]);
    expect(panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
  });
});

const changesControlIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.changes.panel"), exact: true });

const turnPickIn = (window: FrameLocator) =>
  window.getByRole("combobox", { name: text("session.changes.turn") });

const sheetIn = (window: FrameLocator) =>
  window.getByRole("dialog", { name: text("session.changes.panel") });

const turnLabels = [
  "Turn 1: Remember the code word teapot. Reply with the…",
  "Turn 2: What was the code word I asked you to remember?…",
] as const;

const secondTurn = "second-turn";

const textAndFitOf = (element: Element | undefined) => {
  if (element === undefined) {
    return "";
  }
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  const whole = range.getBoundingClientRect().width <= element.getBoundingClientRect().width;
  return `${element.textContent ?? ""} ${whole ? "whole" : "cut"}`;
};

const whole = (text: string) => `${text} whole`;

const cut = (text: string) => `${text} cut`;

const subpixel = 0.05;

const near = (length: number, to: number) => Math.abs(length - to) <= subpixel;

const headAsDrawnIn = (all: (selector: string) => ReadonlyArray<Element>) => {
  const header = all("main header")[0];
  const heading = all("main header h1")[0];
  const folder = all("main header h2")[0];
  const style = header?.ownerDocument.defaultView?.getComputedStyle(header);
  if (
    header === undefined ||
    heading === undefined ||
    folder === undefined ||
    style === undefined
  ) {
    return undefined;
  }
  const content =
    header.getBoundingClientRect().width -
    ["padding-left", "padding-right", "border-left-width", "border-right-width"].reduce(
      (sum, side) => sum + Number.parseFloat(style.getPropertyValue(side)),
      0,
    );
  const titleBox = heading.getBoundingClientRect();
  const folderBox = folder.getBoundingClientRect();
  const cap = 0.4 * content;
  const used = folderBox.right - titleBox.left;
  return {
    title: textAndFitOf(heading),
    folder: textAndFitOf(folder.querySelector("span") ?? undefined),
    folderWidth: near(folderBox.width, 64)
      ? "4rem floor"
      : near(folderBox.width, cap)
        ? "two-fifths cap"
        : folderBox.width > 64 && folderBox.width < cap
          ? "between"
          : `${folderBox.width}px, outside 4rem to ${cap}px`,
    room: near(used, content)
      ? "filled"
      : used < content
        ? "left"
        : `overflowing by ${used - content}px`,
    gap: folderBox.left - titleBox.right,
  };
};

const twoTurnsChangingFiles = async ({
  width = "100%",
  folderName,
}: { readonly width?: string; readonly folderName?: string } = {}) => {
  const folder = await commands.makeRepository({ "a.txt": "a\n" }, folderName);
  const host = await startHost({ recording: secondTurn });
  const [session] = await startSessions(host, [folder]);
  const sessionId = () => session?.id ?? SessionId.make("");
  const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900, { width });
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  await setAsRecorded(host, sessionId(), opened.window, secondTurn);
  const messages = await commands.recordedMessages(secondTurn);
  const playUntil = playUntilIn(host, sessionId);
  const changing: ReadonlyArray<FileChanges> = [
    { write: { "a.txt": "a\nb\n" } },
    { write: { "b.txt": "b\n", "c.txt": "c\n" } },
  ];
  for (const [at, changes] of changing.entries()) {
    await sendIn(opened.window, messages[at] ?? "");
    if (at === 0) {
      await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    }
    await commands.changeRepository(folder, changes);
    await playUntil((saved) => (saved.turns[at]?.changes ?? null) !== null);
  }
  await expect.element(changesCardIn(opened.window, "2 files changed")).toBeVisible();
  return { ...opened, folder, host, sessionId };
};

const headTitles = {
  tiny: "QA",
  short: "QA renamed via slash",
  long: "Tests for the record checks, the docs site, and the sensor archive importer",
} as const;

const headGap = expect.closeTo(12, 1);

type HeadDrawn = Exclude<ReturnType<typeof headAsDrawnIn>, undefined>;

type HeadUnderTitles = readonly [HeadDrawn, HeadDrawn, HeadDrawn];

const bothWhole = (title: string, folder: string): HeadDrawn => ({
  title: whole(title),
  folder: whole(folder),
  folderWidth: "between",
  room: "left",
  gap: headGap,
});

const longTitleCutBeside = (folder: string): HeadDrawn => ({
  title: cut(headTitles.long),
  folder: cut(folder),
  folderWidth: "4rem floor",
  room: "filled",
  gap: headGap,
});

const headUnderEachTitle = async (
  { all, host, sessionId }: Awaited<ReturnType<typeof twoTurnsChangingFiles>>,
  drawn: HeadUnderTitles,
) => {
  for (const [at, title] of [headTitles.tiny, headTitles.short, headTitles.long].entries()) {
    await renamedByHost(host, all, sessionId(), title);
    await expect.poll(() => headAsDrawnIn(all)).toEqual(drawn[at]);
  }
};

const headAtEachWidth = async (
  fixture: Awaited<ReturnType<typeof twoTurnsChangingFiles>>,
  drawn: {
    readonly panelOpen: HeadUnderTitles;
    readonly panelClosed: HeadUnderTitles;
    readonly wide: HeadUnderTitles;
  },
) => {
  const { view, window } = fixture;
  await changesControlIn(window).click();
  await expect.element(panelIn(window)).toBeVisible();
  await headUnderEachTitle(fixture, drawn.panelOpen);

  await changesControlIn(window).click();
  await expect.poll(() => panelIn(window).query()).toBeNull();
  await headUnderEachTitle(fixture, drawn.panelClosed);

  await changesControlIn(window).click();
  const frame = document.querySelector<HTMLIFrameElement>("iframe");
  if (frame !== null) {
    frame.style.width = "2400px";
  }
  await expect.poll(() => view()?.innerWidth).toBe(2400);
  await expect.element(panelIn(window)).toBeVisible();
  await headUnderEachTitle(fixture, drawn.wide);
};

describe("the Changes control and the pick of Turns", () => {
  it("the control at the right end of the Session's head opens the panel at the newest Turn that changed files with every part open, shows as pressed, and closes it on the next click", async () => {
    const { all, window } = await twoTurnsChangingFiles();
    const control = changesControlIn(window);
    await expect.element(control).toBeEnabled();
    await expect.element(control).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() => {
        const box = control.element().getBoundingClientRect();
        const main = all("main")[0]?.getBoundingClientRect();
        return [box.top >= 0, box.bottom <= 48, (main?.right ?? 0) - box.right];
      })
      .toEqual([true, true, 16]);

    await control.click();

    await expect.element(panelIn(window)).toBeVisible();
    await expect.poll(() => panelPartsOf(all)).toEqual(["b.txt true", "c.txt true"]);
    await expect.element(control).toHaveAttribute("aria-pressed", "true");
    await expect.element(turnPickIn(window)).toHaveTextContent(turnLabels[1]);

    await control.click();

    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(control).toHaveAttribute("aria-pressed", "false");
  });

  it("the control opens the changes of a Turn that ran after the connection was lost and came back", async () => {
    const { all, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
      { beforeTheMessage: loseConnection },
    );
    await expect.element(changesCardIn(window, "1 file changed")).toBeVisible();

    await expect.element(changesControlIn(window)).toBeEnabled();
    await changesControlIn(window).click();

    await expect.element(panelIn(window)).toBeVisible();
    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true"]);
  });

  it("the control is disabled in a Session without changes, and disabled with its reason on hover in a folder that is no Git repository", async () => {
    const { window: unchanged } = await turnChangingFiles({ "a.txt": "a\n" }, {});
    await expect.element(answerIn(unchanged)).toBeVisible();
    await expect.element(changesControlIn(unchanged)).toBeDisabled();
    await expect.element(changesControlIn(unchanged)).not.toHaveAttribute("aria-description");

    const folder = await commands.makeFolder({ "a.txt": "a\n" });
    const host = await startHost();
    const [session] = await startSessions(host, [folder]);
    const sessionId = () => session?.id ?? SessionId.make("");
    const { window } = openWindow(addressOf(await hostIdOf(host), sessionId()), 900);
    await expect.element(messageBoxIn(window)).toBeVisible();
    await setAsRecorded(host, sessionId(), window);
    await sendIn(window, await commands.recordedMessage());
    await commands.changeRepository(folder, { write: { "a.txt": "a\nb\n" } });
    await playUntilIn(
      host,
      sessionId,
    )((saved) => saved.turns[0]?.end !== null && saved.turns.length === 1);

    const reason = text("session.changes.noRepository");
    await expect.element(changesControlIn(window)).toHaveAccessibleDescription(reason);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-disabled", "true");
    await expect.element(changesControlIn(window)).toHaveAttribute("title", reason);
    const control = changesControlIn(window).element();
    const lookOf = () => {
      const style = getComputedStyle(control);
      return [style.backgroundColor, style.color];
    };
    const resting = lookOf();
    await userEvent.hover(changesControlIn(window));
    await expect
      .poll(() => ({
        hovered: control.matches(":hover"),
        moving: control.getAnimations().length,
        look: lookOf(),
      }))
      .toEqual({ hovered: true, moving: 0, look: resting });
    const top = control.getBoundingClientRect().top;
    await userEvent.pointer({ target: changesControlIn(window), keys: "[MouseLeft>]" });
    try {
      await expect
        .poll(() => ({
          pressed: control.matches(":active"),
          moving: control.getAnimations().length,
          top: control.getBoundingClientRect().top,
        }))
        .toEqual({ pressed: true, moving: 0, top });
    } finally {
      await userEvent.pointer("[/MouseLeft]");
    }
    await expect.poll(() => sheetIn(window).query() ?? panelIn(window).query()).toBeNull();
    control.focus();
    await userEvent.tab({ shift: true });
    await expect.element(changesControlIn(window)).not.toHaveFocus();
    await userEvent.tab();
    await expect.element(changesControlIn(window)).toHaveFocus();
  });

  it("in a folder that stopped being a Git repository after a Turn that changed files, the control stays disabled with its reason and opens nothing", async () => {
    const { folder, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );
    await expect.element(changesControlIn(window)).toBeEnabled();
    await commands.unmakeRepository(folder);

    await sendIn(window, await commands.recordedMessage());
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((turn) => turn.end !== null),
    );

    const reason = text("session.changes.noRepository");
    await expect.element(changesControlIn(window)).toHaveAccessibleDescription(reason);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-disabled", "true");
    await changesControlIn(window).click({ force: true });
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "false");
  });

  it("in a folder its repository ignores and tracks nothing in, the control is disabled as in a folder that is no Git repository", async () => {
    const top = await commands.makeRepository({ ".gitignore": "ignored/\n" });
    await commands.changeRepository(top, { write: { "ignored/a.txt": "a\n" } });
    const host = await startHost();
    const [session] = await startSessions(host, [`${top}/ignored`]);
    const sessionId = () => session?.id ?? SessionId.make("");
    const { window } = openWindow(addressOf(await hostIdOf(host), sessionId()), 900);
    await expect.element(messageBoxIn(window)).toBeVisible();
    await setAsRecorded(host, sessionId(), window);
    await sendIn(window, await commands.recordedMessage());
    await commands.changeRepository(top, { write: { "ignored/a.txt": "a\nb\n" } });
    await playUntilIn(
      host,
      sessionId,
    )((saved) => saved.turns[0]?.end !== null && saved.turns.length === 1);

    await expect
      .element(changesControlIn(window))
      .toHaveAccessibleDescription(text("session.changes.noRepository"));
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-disabled", "true");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("another Turn picked in the panel shows that Turn's files, with every part open", async () => {
    const { all, window } = await twoTurnsChangingFiles();
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^c\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);

    await turnPickIn(window).click();
    const options = window.getByRole("option");
    await expect
      .poll(() => options.elements().map((option) => option.textContent))
      .toEqual([turnLabels[0], turnLabels[1]]);
    await window.getByRole("option", { name: turnLabels[0] }).click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true"]);
    await expect.poll(() => panelLinesOf(all, "a.txt")).toEqual(["1 a", "2+b"]);
    await expect.element(turnPickIn(window)).toHaveTextContent(turnLabels[0]);
  });

  it("opens the pick of Turns with no style element, which the Shell's policy refuses", async () => {
    const { all, view, window } = await twoTurnsChangingFiles();
    const page = view()?.document;
    if (page === undefined) {
      throw new Error("The Window's page has not loaded.");
    }
    const probe = page.createElement("style");
    probe.textContent = "a {}";
    page.head.append(probe);
    probe.remove();
    await expect.poll(() => shell.refused).toEqual(["style-src-elem enforce"]);
    expect(shell.styleElements).toBe(1);
    shell.refused.length = 0;
    shell.styleElements = 0;
    await changesControlIn(window).click();

    await turnPickIn(window).click();

    await expect.poll(() => window.getByRole("option").elements().length).toBe(2);
    expect(all("style")).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => window.getByRole("option").query()).toBeNull();
    expect(shell.refused).toEqual([]);
  });

  it("in a Window narrower than 1,100 pixels the panel opens as a sheet over the main area and closes from its control, and is a column again in a wider one", async () => {
    const { all, window } = await twoTurnsChangingFiles({ width: "900px" });

    await changesControlIn(window).click();

    await expect.element(sheetIn(window)).toBeVisible();
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect
      .poll(() =>
        all("[role=dialog] [data-file]").map(
          (part) =>
            `${part.getAttribute("data-file")} ${part.querySelector("button")?.getAttribute("aria-expanded")}`,
        ),
      )
      .toEqual(["b.txt true", "c.txt true"]);
    await expect
      .poll(() => {
        const sheet = all("[role=dialog]")[0]?.getBoundingClientRect();
        const main = all("main")[0]?.getBoundingClientRect();
        return [
          sheet?.right,
          (sheet?.left ?? Infinity) <= (main?.left ?? 0),
          sheet?.top,
          sheet?.bottom,
        ];
      })
      .toEqual([900, true, 0, 900]);

    await sheetIn(window)
      .getByRole("button", { name: text("session.changes.close") })
      .click();

    await expect.poll(() => sheetIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "false");
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: text("session.changes.show") })
      .click();
    await expect.element(sheetIn(window)).toBeVisible();
    const frame = document.querySelector<HTMLIFrameElement>("iframe");
    if (frame !== null) {
      frame.style.width = "1200px";
    }
    await expect.element(panelIn(window)).toBeVisible();
    await expect.poll(() => sheetIn(window).query()).toBeNull();
  });

  for (const folderName of [
    "weather-station-sensor-readings-archive",
    "dm-bench-qa-b-repo-a-longname-tO4WNP",
  ]) {
    it(`the long folder name ${folderName} is cut first, to at most two fifths of the head and no less than 4rem, so a title that fits shows whole to the subpixel, at the width the Shell opens the Window with the panel open and closed and in a wide one`, async () => {
      const fixture = await twoTurnsChangingFiles({ width: "1100px", folderName });
      await headAtEachWidth(fixture, {
        panelOpen: [
          {
            title: whole(headTitles.tiny),
            folder: cut(folderName),
            folderWidth: "two-fifths cap",
            room: "left",
            gap: headGap,
          },
          {
            title: whole(headTitles.short),
            folder: cut(folderName),
            folderWidth: "between",
            room: "filled",
            gap: headGap,
          },
          longTitleCutBeside(folderName),
        ],
        panelClosed: [
          bothWhole(headTitles.tiny, folderName),
          bothWhole(headTitles.short, folderName),
          {
            title: whole(headTitles.long),
            folder: cut(folderName),
            folderWidth: "between",
            room: "filled",
            gap: headGap,
          },
        ],
        wide: [
          bothWhole(headTitles.tiny, folderName),
          bothWhole(headTitles.short, folderName),
          bothWhole(headTitles.long, folderName),
        ],
      });
    });
  }

  it("a short folder name sits beside a title that fits, both whole, and is cut to 4rem before a long title is cut, at the width the Shell opens the Window with the panel open and closed and in a wide one", async () => {
    const fixture = await twoTurnsChangingFiles({ width: "1100px", folderName: "dm-bench" });
    const everyTitleWhole: HeadUnderTitles = [
      bothWhole(headTitles.tiny, "dm-bench"),
      bothWhole(headTitles.short, "dm-bench"),
      bothWhole(headTitles.long, "dm-bench"),
    ];
    await headAtEachWidth(fixture, {
      panelOpen: [
        bothWhole(headTitles.tiny, "dm-bench"),
        bothWhole(headTitles.short, "dm-bench"),
        longTitleCutBeside("dm-bench"),
      ],
      panelClosed: everyTitleWhole,
      wide: everyTitleWhole,
    });
  });

  it("keeps the sheet closed while the Settings page covers the Session, also once the Window narrows, and shows it again when the page closes", async () => {
    const { view, window } = await twoTurnsChangingFiles({ width: "1200px" });
    await changesControlIn(window).click();
    await expect.element(panelIn(window)).toBeVisible();
    await openSettingsIn(window);

    const frame = document.querySelector<HTMLIFrameElement>("iframe");
    if (frame !== null) {
      frame.style.width = "900px";
    }
    await expect.poll(() => view()?.innerWidth).toBe(900);
    await notificationsSwitchIn(window).click();
    await expectSwitchShows(window, false);
    await expect.poll(() => sheetIn(window).query()).toBeNull();

    await window.getByRole("button", { name: text("settings.close") }).click();
    await expect.element(sheetIn(window)).toBeVisible();
  });

  it("keeps the panel's Turn and file per Session across a switch to another Session and back", async () => {
    const { address, all, folder, host, sessionId, window } = await twoTurnsChangingFiles();
    await startSessions(host, [site]);
    await changesCardIn(window, "2 files changed")
      .getByRole("button", { name: /^c\.txt/u })
      .click();
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);

    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(sessionId());
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(changesControlIn(window)).toBeDisabled();
    await rowOfProject(window, folder.split("/").at(-1) ?? "").click();

    await expect.poll(() => sessionIdIn(address())).toBe(sessionId());
    await expect.poll(() => panelPartsOf(all)).toEqual(["c.txt true", "b.txt false"]);
    await expect.element(changesControlIn(window)).toHaveAttribute("aria-pressed", "true");
  });
});
