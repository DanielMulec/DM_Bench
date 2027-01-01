import { hostImagesOf, shellChannelName } from "@dm-bench/core/client";
import type { ShellChannel } from "@dm-bench/core/client";
import { imagesKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import {
  Allow,
  AllowForSession,
  Deny,
  OwnAnswer,
  PickedOptions,
  QuestionAnswers,
  SessionItemId,
} from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { surfacesThrowingName } from "@dm-bench/ui/error-boundary";
import { Effect, Redacted } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import type { HostOptions, RunningHost } from "../test-support/hosts.ts";
import type { FileChanges } from "../test-support/repositories.ts";
import { untilDeclared } from "../test-support/declarations.ts";
import { showHostLogOnFailure } from "../test-support/host-log.ts";
import { dataCarrying, pngOfSize } from "../test-support/files.ts";
import type { FileHanded } from "../test-support/files.ts";
import { installShellName, windowPagePath } from "../test-support/page-names.ts";
import { restartedHost } from "../test-support/restarted-host.ts";
import { askHost, savedSession } from "../test-support/asking-the-host.ts";
import type { SavedSession } from "../test-support/asking-the-host.ts";
import { newShotNames } from "./shot-names.ts";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    colourScheme: (scheme: "light" | "dark") => Promise<void>;
  }
}

const shotsFolder = "../../../.shots";
const schemes = ["light", "dark"] as const;
const openingSize = { width: 1100, height: 800 };
const app = "/Users/someone/code/dm-bench";
const site = "/Users/someone/code/weather-station";
const recipes = "/Users/someone/code/recipe-box";

const shell: {
  host: RunningHost | undefined;
  throwing: Array<string>;
  imageReads: Promise<void> | undefined;
  sendsNothing: boolean;
  onItsWay: Array<() => void> | undefined;
} = {
  host: undefined,
  throwing: [],
  imageReads: undefined,
  sendsNothing: false,
  onItsWay: undefined,
};
const standIn: ShellChannel = {
  hostAddress: async () => {
    if (shell.host === undefined) {
      throw new Error("No Host is running.");
    }
    return { url: shell.host.url, access: shell.host.access };
  },
  pickFolder: async () => null,
  followWindowInFront: (listener) => {
    listener(false);
    return () => {};
  },
  showNotification: async () => {},
  followNotificationClicks: () => () => {},
};
Reflect.set(globalThis, installShellName, (child: Window) => {
  Reflect.set(child, shellChannelName, standIn);
  Reflect.set(child, surfacesThrowingName, shell.throwing);
  const page: Window & typeof globalThis = Object.assign(child);
  page.WebSocket = class extends page.WebSocket {
    override send(data: Parameters<WebSocket["send"]>[0]) {
      if (shell.onItsWay !== undefined) {
        shell.onItsWay.push(() => super.send(data));
      } else if (!shell.sendsNothing) {
        super.send(data);
      }
    }
  };
  const held = shell.imageReads;
  if (held !== undefined) {
    const fetchOfThePage = child.fetch.bind(child);
    child.fetch = async (input, init) => {
      if ((init?.method ?? "GET") === "GET" && String(input).includes("/images/")) {
        await held;
      }
      return fetchOfThePage(input, init);
    };
  }
});

afterEach(async (test) => {
  showHostLogOnFailure(test);
  document.body.replaceChildren();
  shell.host = undefined;
  shell.throwing = [];
  shell.imageReads = undefined;
  shell.sendsNothing = false;
  shell.onItsWay = undefined;
  localStorage.clear();
  await commands.endHosts();
});

const startHost = async (options?: HostOptions) => {
  // oxlint-disable-next-line effecttsgo/global-date -- the page counts a running Turn on the device's clock, so the Host's starts a minute before it
  shell.host = await commands.startHost({ clockAt: Date.now() - 60_000, ...options });
  return shell.host;
};

const openWindow = (
  address = "",
  { height, width }: { readonly height: number; readonly width: number } = openingSize,
) => {
  const frame = document.createElement("iframe");
  frame.src = `${windowPagePath}${address}`;
  frame.dataset["testid"] = "window";
  frame.style.width = `${width}px`;
  frame.style.height = `${height}px`;
  frame.style.border = "0";
  document.body.style.margin = "0";
  document.body.replaceChildren(frame);
  return {
    window: page.frameLocator(page.getByTestId("window")),
    doc: () => frame.contentDocument,
  };
};

type OpenedWindow = ReturnType<typeof openWindow>;

const nextFrame = (view: Window) =>
  new Promise<void>((resolve) => {
    view.requestAnimationFrame(() => resolve());
  });

const settled = async (doc: Document | null) => {
  const view = doc?.defaultView;
  if (doc === null || view === null || view === undefined) {
    return;
  }
  await doc.fonts.ready;
  await nextFrame(view);
  const ending = doc
    .getAnimations()
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity);
  await Promise.all(ending.map((animation) => animation.finished.catch(() => undefined)));
  await nextFrame(view);
};

const shotNames = newShotNames();

const shoot = async ({ doc }: OpenedWindow, name: string) => {
  shotNames.take(name);
  for (const scheme of schemes) {
    await commands.colourScheme(scheme);
    await settled(doc());
    await page.getByTestId("window").screenshot({ path: `${shotsFolder}/${name}-${scheme}.png` });
  }
};

const playUntil = async (
  host: RunningHost,
  sessionId: SessionId,
  done: (saved: SavedSession) => boolean,
) => {
  for (let step = 0; step < 3000; step += 1) {
    const saved = await savedSession(host, sessionId);
    if (saved !== undefined && done(saved)) {
      return saved;
    }
    await commands.advanceClock(host.url, 100);
  }
  throw new Error("The recording never reached the state.");
};

const turnEnded = (saved: SavedSession) =>
  saved.turns.length > 0 && saved.turns.every((turn) => turn.end !== null);
const openRequestOf = (saved: SavedSession) =>
  saved.items.find((item) => item.content._tag === "HarnessRequest" && item.closing === null);
const requestWaiting = (saved: SavedSession) => openRequestOf(saved) !== undefined;
const answerStreams = (saved: SavedSession) =>
  saved.items.some((item) => item.content._tag === "AnswerText" && item.closing === null);
const toolCallRunning = (saved: SavedSession) =>
  saved.items.some((item) => item.content._tag === "ToolCall" && item.closing === null);

const startSession = async (host: RunningHost, folder: string, recording: string) => {
  const session = await askHost(host, (client) =>
    Effect.flatMap(client.ProjectForFolder({ folder }), (project) =>
      client.StartSession({ projectId: project.id }),
    ),
  );
  const settings = await commands.recordedSettings(recording);
  await askHost(host, (client) =>
    client.ChangeSessionSettings({
      sessionId: session.id,
      permissionMode: settings.permissionMode,
      plan: settings.plan,
    }),
  );
  return session.id;
};

const sendWithImages = (
  host: RunningHost,
  sessionId: SessionId,
  message: string,
  images: ReadonlyArray<string>,
) =>
  askHost(host, (client) =>
    client.SendMessage({
      sessionId,
      itemId: SessionItemId.make(crypto.randomUUID()),
      text: message,
      images,
    }),
  );

const sendTo = (host: RunningHost, sessionId: SessionId, message: string) =>
  askHost(host, (client) =>
    client.SendMessage({
      sessionId,
      itemId: SessionItemId.make(crypto.randomUUID()),
      text: message,
    }),
  );

const rename = (host: RunningHost, sessionId: SessionId, title: string) =>
  askHost(host, (client) => client.RenameSession({ sessionId, title }));

const addressOf = async (host: RunningHost, sessionId: SessionId) => {
  const { id } = await askHost(host, (client) => client.DescribeHost());
  return `?${new URLSearchParams({ host: id, session: sessionId }).toString()}`;
};

const oneSession = async (
  recording: string,
  title: string,
  { height = openingSize.height, ...options }: HostOptions & { readonly height?: number } = {},
) => {
  const host = await startHost({ recording, ...options });
  const id = await startSession(host, app, recording);
  await rename(host, id, title);
  const opened = openWindow(await addressOf(host, id), { ...openingSize, height });
  await expect
    .element(opened.window.getByRole("textbox", { name: text("session.messageBox") }))
    .toBeVisible();
  return { host, id, opened, window: opened.window };
};

const answerEach = async (
  host: RunningHost,
  id: SessionId,
  answer: Allow | AllowForSession | Deny,
  done: (saved: SavedSession) => boolean,
) => {
  for (;;) {
    const saved = await playUntil(host, id, (now) => done(now) || requestWaiting(now));
    const request = openRequestOf(saved);
    if (done(saved) || request === undefined) {
      return saved;
    }
    await askHost(host, (client) =>
      client.AnswerRequest({ sessionId: id, itemId: request.id, answer }),
    );
  }
};

const requestCard = (opened: OpenedWindow) =>
  opened.window.getByRole("region", { name: text("session.request") });

const answersOn = (opened: OpenedWindow) =>
  requestCard(opened)
    .getByRole("button")
    .elements()
    .map((button) => button.textContent)
    .filter((name) => name !== text("session.stop"));

const markIn = (opened: OpenedWindow, mark: Parameters<typeof text>[0]) =>
  opened.window.getByRole("navigation").getByRole("img", { name: text(mark) });

const noRequestCardIn = (opened: OpenedWindow) =>
  expect.poll(() => requestCard(opened).query()).toBeNull();

const workedLineIn = (opened: OpenedWindow) =>
  opened.window.getByRole("button", { name: /^Worked for/u });

const lines = (count: number, word: string) =>
  Array.from({ length: count }, (_, index) => `${word} ${index + 1}`).join("\n");

const turnChanging = async (
  files: Readonly<Record<string, string>>,
  changes: FileChanges,
  title = "Tests for the scripts and a docs site",
) => {
  const recording = "plain-text-answer";
  const folder = await commands.makeRepository(files, "dm-bench");
  const host = await startHost({ recording });
  const id = await startSession(host, folder, recording);
  await rename(host, id, title);
  const opened = openWindow(await addressOf(host, id));
  await sendTo(host, id, await commands.recordedMessage(recording));
  await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
  await commands.changeRepository(folder, changes);
  await playUntil(host, id, (saved) => (saved.turns[0]?.changes ?? null) !== null);
  await expect
    .element(opened.window.getByRole("region", { name: /files? changed/u }))
    .toBeVisible();
  return { folder, host, id, opened };
};

const pythonTest = [
  '"""Tests for scripts/check-records.py. Standard library only, and gh is never called.',
  "",
  "Run from the repo root: python3 -m unittest discover -s scripts/tests",
  '"""',
  "import contextlib",
  "import importlib.util",
  "import io",
  "import json",
  "import os",
  "import pathlib",
  "import sys",
  "import tempfile",
  "import time",
  "import unittest",
  "from unittest import mock",
  "",
  'SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "check-records.py"',
  "# The file name has a hyphen, so it cannot be imported by name.",
  'spec = importlib.util.spec_from_file_location("check_records", SCRIPT)',
  "records = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(records)",
  "",
  "",
  'def ticket(title, state="OPEN", body="", comments=()):',
  '    return {"title": title, "state": state, "body": body, "comments": list(comments)}',
  "",
  "",
  'def comment(body="Done.", created="2026-03-05T12:00:00Z"):',
  '    return {"body": body, "createdAt": created}',
  "",
  "",
  "class TrackerTest(unittest.TestCase):",
  "    def setUp(self):",
  "        # The resolution date is compared in local time, so pin the time zone.",
  "        self.addCleanup(time.tzset)",
  '        patcher = mock.patch.dict(os.environ, {"TZ": "UTC"})',
  "        patcher.start()",
  "        self.addCleanup(patcher.stop)",
].join("\n");

const newestList = (saved: SavedSession) =>
  saved.items
    .flatMap((item) => (item.content._tag === "TodoList" ? [item.content.todos] : []))
    .at(-1) ?? [];

const openTasks = (saved: SavedSession) =>
  saved.items.filter((item) => item.content._tag === "BackgroundTask" && item.closing === null);

const changesControlIn = ({ window }: OpenedWindow) =>
  window.getByRole("button", { name: text("session.changes.panel"), exact: true });

const twoTurnsChanging = async ({
  width = openingSize.width,
  folderName = "dm-bench",
  ...options
}: {
  readonly width?: number;
  readonly folderName?: string;
  readonly startUpFrom?: string;
} = {}) => {
  const recording = "second-turn";
  const folder = await commands.makeRepository(
    { "scripts/check-records.py": `${lines(40, "check")}\n` },
    folderName,
  );
  const host = await startHost({ recording, ...options });
  const id = await startSession(host, folder, recording);
  await rename(host, id, "Tests for the scripts and a docs site");
  const opened = openWindow(await addressOf(host, id), { ...openingSize, width });
  const messages = await commands.recordedMessages(recording);
  const changing: ReadonlyArray<FileChanges> = [
    { write: { "scripts/check-records.py": `${lines(36, "check")}\n${lines(9, "fixed")}\n` } },
    {
      write: {
        "scripts/tests/test_check_records.py": `${pythonTest}\n${lines(222, "    pass  #")}\n`,
        "scripts/README.md": `${lines(70, "line")}\n`,
      },
    },
  ];
  for (const [at, changes] of changing.entries()) {
    await sendTo(host, id, messages[at] ?? "");
    if (at === 0) {
      await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    }
    await commands.changeRepository(folder, changes);
    await playUntil(host, id, (saved) => (saved.turns[at]?.changes ?? null) !== null);
  }
  await expect
    .element(opened.window.getByRole("region", { name: "2 files changed" }))
    .toBeVisible();
  return { host, id, opened };
};

const answeredWithImages = async (
  recording: string,
  title: string,
  width: number,
  height: number,
) => {
  const host = await startHost({ recording });
  const id = await startSession(host, app, recording);
  await rename(host, id, title);
  const message = await commands.recordedMessage(recording);
  const stored = await Promise.all(
    (await commands.recordedImages(recording)).map(({ base64 }) =>
      Effect.runPromise(
        hostImagesOf({ url: host.url, access: Redacted.make(host.access) }).store(bytesOf(base64)),
      ),
    ),
  );
  await sendWithImages(
    host,
    id,
    message,
    stored.map((image) => image.id),
  );
  await playUntil(host, id, turnEnded);
  const picture = await drawnCircle(width, height);
  for (const image of stored) {
    await commands.replaceStoredImage(host.dataFolder, image.id, picture);
  }
  const opened = openWindow(await addressOf(host, id));
  await expect
    .poll(() => opened.doc()?.querySelector<HTMLImageElement>("img[data-image-id]")?.naturalWidth)
    .toBe(width);
  return opened;
};

describe("the Window's states, in Light and Dark", () => {
  it("the empty state", async () => {
    await startHost();
    const opened = openWindow();
    await expect.element(opened.window.getByText(text("frame.emptyState.title"))).toBeVisible();
    await shoot(opened, "empty");
  });

  it("the sidebar with every mark", async () => {
    const recording = "permission-allowed";
    const host = await startHost({ recording });
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    const message = await commands.recordedMessage(recording);
    const open = await startSession(host, app, recording);
    await rename(host, open, "Tests for the scripts and a docs site");
    await sendTo(host, open, message);
    await answerEach(host, open, new Allow({}), turnEnded);
    const unread = await startSession(host, app, recording);
    await rename(host, unread, "Rename Thread to Session everywhere");
    await sendTo(host, unread, message);
    await answerEach(host, unread, new Allow({}), turnEnded);
    const cut = await startSession(host, site, recording);
    await rename(host, cut, "Move the sensor readings to SQLite");
    await sendTo(host, cut, message);
    await playUntil(host, cut, (saved) =>
      saved.items.some((item) => item.content._tag === "Thinking"),
    );
    await commands.stopHost(host.url);
    const again = await startHost({
      recording,
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const waiting = await startSession(again, site, recording);
    await rename(again, waiting, "Night mode for the display");
    await sendTo(again, waiting, message);
    await playUntil(again, waiting, requestWaiting);
    const working = await startSession(again, recipes, recording);
    await rename(again, working, "Import recipes from the old app");
    await sendTo(again, working, message);
    await commands.advanceClock(again.url, 300);
    const quiet = await startSession(again, recipes, recording);
    await rename(again, quiet, "Print layout for A5 cards");
    const opened = openWindow(await addressOf(again, open));
    await expect.element(markIn(opened, "frame.mark.waitingForUser")).toBeVisible();
    await expect.element(markIn(opened, "frame.mark.working")).toBeVisible();
    await expect.element(markIn(opened, "frame.mark.failed")).toBeVisible();
    await expect.poll(() => markIn(opened, "frame.mark.finishedUnread").all().length).toBe(2);
    await shoot(opened, "sidebar-marks");
  });

  it("a finished Turn with a Markdown answer", async () => {
    const { host, id, opened } = await oneSession("plain-text-answer", "Teas of the world");
    await sendTo(host, id, await commands.recordedMessage("plain-text-answer"));
    await playUntil(host, id, turnEnded);
    await expect.element(opened.window.getByRole("heading", { name: "Teas" })).toBeVisible();
    await shoot(opened, "answer-markdown");
  });

  it("a finished Turn with its work open", async () => {
    const { host, id, opened } = await oneSession("tool-calls", "Write, read and list files");
    await sendTo(host, id, await commands.recordedMessage("tool-calls"));
    await answerEach(host, id, new Deny({ words: null }), turnEnded);
    await opened.window.getByRole("button", { name: /^Worked for/u }).click();
    await opened.window.getByRole("button", { name: /Bash\s*ls -a/u }).click();
    await shoot(opened, "work-open");
  });

  it("a finished Turn whose answer was followed by a tool call and a todo update", async () => {
    const recording = "answer-before-work";
    const { host, id, opened } = await oneSession(recording, "Writing a, b, and c files");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    await expect.element(workedLineIn(opened)).toHaveAttribute("aria-expanded", "false");
    await expect.element(opened.window.getByText(/each hold their own letter/u)).toBeVisible();
    await shoot(opened, "answer-before-work-folded");
  });

  it("a running Turn with a subagent", async () => {
    const { host, id, opened } = await oneSession("subagent", "Count the files with a subagent");
    await sendTo(host, id, await commands.recordedMessage("subagent"));
    await playUntil(host, id, (saved) =>
      saved.items.some((item) => item.subagent !== null && item.content._tag === "ToolCall"),
    );
    await expect.element(opened.window.getByRole("region", { name: /Subagent/u })).toBeVisible();
    await shoot(opened, "running-subagent");
  });

  it("a permission with the change it makes", async () => {
    const { host, id, opened } = await oneSession("permission-allowed", "Write the notes file");
    await sendTo(host, id, await commands.recordedMessage("permission-allowed"));
    await playUntil(host, id, requestWaiting);
    await expect.element(requestCard(opened)).toBeVisible();
    await shoot(opened, "permission");
  });

  it("two permissions waiting", async () => {
    const { host, id, opened } = await oneSession("subagent-requests", "Two subagents at once");
    await sendTo(host, id, await commands.recordedMessage("subagent-requests"));
    await playUntil(
      host,
      id,
      (saved) =>
        saved.items.filter(
          (item) => item.content._tag === "HarnessRequest" && item.closing === null,
        ).length > 1,
    );
    await expect
      .element(
        requestCard(opened).getByText(
          text("session.request.position", { position: "1", count: "2" }),
        ),
      )
      .toBeVisible();
    await shoot(opened, "permissions-waiting");
  });

  it("a permission with its three answers, and its tool call allowed for the Session", async () => {
    const recording = "permission-allowed-for-session";
    const { host, id, opened } = await oneSession(recording, "Touch the marker file");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, requestWaiting);
    await expect
      .poll(() => answersOn(opened))
      .toEqual([
        text("session.request.allow"),
        text("session.request.allowForSession"),
        text("session.request.deny"),
      ]);
    await shoot(opened, "permission-three-answers");

    await answerEach(host, id, new AllowForSession({}), turnEnded);
    await workedLineIn(opened).click();
    await expect
      .element(opened.window.getByText(text("session.tool.allowedForSession")))
      .toBeVisible();
    await shoot(opened, "permission-allowed-for-session");
  });

  it("a permission for which the Harness allows no standing rule, with two answers", async () => {
    const recording = "permission-no-standing-rule";
    const { host, id, opened } = await oneSession(recording, "Write the notes file");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, requestWaiting);
    await expect
      .poll(() => answersOn(opened))
      .toEqual([text("session.request.allow"), text("session.request.deny")]);
    await shoot(opened, "permission-two-answers");
  });

  it("a question, page by page, and its answers", async () => {
    const { host, id, opened } = await oneSession("question-answered", "Pick a drink and a cup");
    await sendTo(host, id, await commands.recordedMessage("question-answered"));
    await playUntil(host, id, requestWaiting);
    const card = requestCard(opened);
    const next = card.getByRole("button", { name: text("session.request.next") });
    await card.getByRole("radio", { name: "Tea" }).click();
    await shoot(opened, "question-first");
    await next.click();
    await card.getByRole("checkbox", { name: "Biscuits" }).click();
    await card.getByRole("checkbox", { name: "Cake" }).click();
    await shoot(opened, "question-second");
    await next.click();
    await card
      .getByRole("textbox", {
        name: text("session.request.ownAnswer", { question: "Which cup would you like?" }),
      })
      .fill("A tall glass");
    await card.getByRole("button", { name: text("session.request.sendAnswers") }).click();
    await playUntil(host, id, turnEnded);
    await noRequestCardIn(opened);
    await expect.element(workedLineIn(opened)).toBeVisible();
    await shoot(opened, "question-answered");
  });

  it("a question left open under its cut Turn by a restart of the Host", async () => {
    const recording = "question-answered";
    const host = await startHost({ recording });
    const id = await startSession(host, app, recording);
    await rename(host, id, "Pick a drink and a cup");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, requestWaiting);
    const again = await restartedHost(host, startHost, recording);
    const opened = openWindow(await addressOf(again, id));
    await expect.element(opened.window.getByText(text("session.turn.cut"))).toBeVisible();
    await requestCard(opened).getByRole("radio", { name: "Tea" }).click();
    await shoot(opened, "question-after-restart");
  });

  it("an answer the Harness did not confirm, while the Turn runs and once it was stopped", async () => {
    const recording = "question-answered";
    const { host, id, opened } = await oneSession(recording, "Pick a drink and a cup", {
      takesNoAnswer: true,
    });
    await sendTo(host, id, await commands.recordedMessage(recording));
    const request = openRequestOf(await playUntil(host, id, requestWaiting));
    if (request === undefined) {
      return expect.unreachable("The Harness waits for no answer.");
    }
    await expect.element(requestCard(opened)).toBeVisible();
    const answers = [
      new PickedOptions({ labels: ["Tea"] }),
      new PickedOptions({ labels: ["Biscuits", "Cake"] }),
      new OwnAnswer({ text: "A tall glass" }),
    ];
    await askHost(host, (client) =>
      client.AnswerRequest({
        sessionId: id,
        itemId: request.id,
        answer: new QuestionAnswers({ answers }),
      }),
    );
    const answerAndLineStand = async (
      line: "session.answerUnconfirmed" | "session.answerUnconfirmed.turnRuns",
    ) => {
      await noRequestCardIn(opened);
      await expect.element(opened.window.getByText("A tall glass", { exact: true })).toBeVisible();
      await expect.element(opened.window.getByText(text(line), { exact: true })).toBeVisible();
    };
    await answerAndLineStand("session.answerUnconfirmed.turnRuns");
    await shoot(opened, "answer-unconfirmed");

    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    await playUntil(host, id, turnEnded);
    await expect.element(opened.window.getByText(text("session.turn.stopped"))).toBeVisible();
    await answerAndLineStand("session.answerUnconfirmed");
    await shoot(opened, "answer-unconfirmed-turn-stopped");
  });

  it("a plan to approve, and approved", async () => {
    const { host, id, opened } = await oneSession("plan-approved-accept-edits", "Plan the notes");
    await sendTo(host, id, await commands.recordedMessage("plan-approved-accept-edits"));
    await playUntil(host, id, requestWaiting);
    await expect.element(requestCard(opened)).toBeVisible();
    await shoot(opened, "plan");
    await opened.window
      .getByRole("button", { name: text("session.request.approve"), exact: true })
      .click();
    await answerEach(host, id, new Allow({}), turnEnded);
    await noRequestCardIn(opened);
    await expect.element(workedLineIn(opened)).toBeVisible();
    await shoot(opened, "plan-approved");
  });

  it("a failed Turn's notice", async () => {
    const { host, id, opened } = await oneSession("failing-turn", "A Turn that fails");
    await sendTo(host, id, await commands.recordedMessage("failing-turn"));
    await playUntil(host, id, turnEnded);
    await expect
      .element(opened.window.getByText("Not logged in · Please run /login", { exact: true }))
      .toBeVisible();
    await shoot(opened, "notice-failed");
  });

  it("a message sent into a running Turn, then the Turn stopped", async () => {
    const { host, id, opened } = await oneSession("message-not-taken", "Stop with a message");
    const [first = "", second = ""] = await commands.recordedMessages("message-not-taken");
    await sendTo(host, id, first);
    await playUntil(host, id, toolCallRunning);
    await sendTo(host, id, second);
    await expect.element(opened.window.getByText(second)).toBeVisible();
    await shoot(opened, "message-into-running-turn");
    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    await playUntil(host, id, turnEnded);
    await expect.element(opened.window.getByText(text("session.turn.stopped"))).toBeVisible();
    await shoot(opened, "stopped-message-not-taken");
  });

  it("a message the running Turn took", async () => {
    const { host, id, opened } = await oneSession("message-into-turn", "Two messages, one Turn");
    const [first = "", second = ""] = await commands.recordedMessages("message-into-turn");
    await sendTo(host, id, first);
    await playUntil(host, id, toolCallRunning);
    await sendTo(host, id, second);
    await playUntil(host, id, turnEnded);
    await expect.element(workedLineIn(opened)).toBeVisible();
    await shoot(opened, "message-taken");
  });

  it("the message box, written in, while a Turn runs with a picker open, the line for a Permission Mode picked then, and a message refused for it", async () => {
    const { host, id, opened } = await oneSession("message-into-turn", "Two messages, one Turn");
    const [first = ""] = await commands.recordedMessages("message-into-turn");
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    await box.fill("Also check the README for typos");
    await shoot(opened, "message-box");
    await box.fill("");
    await sendTo(host, id, first);
    await playUntil(host, id, toolCallRunning);
    await expect
      .element(opened.window.getByRole("button", { name: text("session.stop") }))
      .toBeVisible();
    await box.fill("Then also reply with second");
    const mode = opened.window.getByRole("button", { name: /^Permission Mode: /u });
    await mode.click();
    await expect
      .poll(() => opened.doc()?.querySelectorAll("[role=menuitemradio]").length ?? 0)
      .toBeGreaterThan(0);
    await shoot(opened, "message-box-running-picker-open");
    await opened.window
      .getByRole("menuitemradio", {
        name: text("session.permissionMode.askForApproval"),
        exact: true,
      })
      .click();
    const line = text("session.permissionMode.nextMessage", {
      mode: text("session.permissionMode.askForApproval"),
    });
    await expect.element(opened.window.getByText(line)).toBeVisible();
    await userEvent.unhover(mode);
    await shoot(opened, "permission-mode-next-message");
    await expect
      .element(opened.window.getByRole("button", { name: text("session.send") }))
      .toBeEnabled();
    await box.click();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(opened.window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.permissionModeChanged"));
    await expect.element(box).toHaveValue("Then also reply with second");
    await userEvent.unhover(box);
    await shoot(opened, "message-refused-permission-mode-changed");
  });

  it("the Model menu", async () => {
    const { host, id, opened } = await oneSession("picked-model", "Pick a Model");
    await untilDeclared(host, id);
    await opened.window.getByRole("button", { name: /^Model: /u }).click();
    await shoot(opened, "model-menu");
  });

  it("a row's menu and the delete question", async () => {
    const { opened } = await oneSession("plain-text-answer", "Shopping list groups the week");
    await opened.window
      .getByRole("navigation")
      .getByRole("button", {
        name: text("frame.sessionMenu", { session: "Shopping list groups the week" }),
      })
      .click();
    await shoot(opened, "row-menu");
    await opened.window.getByRole("menuitem", { name: text("frame.delete") }).click();
    await expect.element(opened.window.getByRole("alertdialog")).toBeVisible();
    await shoot(opened, "delete-question");
  });

  it("the rename field, and a refused rename", async () => {
    const { opened } = await oneSession("plain-text-answer", "Scale ingredients to any servings");
    await opened.window.getByRole("navigation").getByRole("link").dblClick();
    await shoot(opened, "rename");
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}{Backspace}{Enter}");
    await expect.element(opened.window.getByRole("alert")).toBeVisible();
    await shoot(opened, "rename-refused");
  });

  it("scrolled up, with Latest", async () => {
    const { host, id, opened } = await oneSession("plain-text-answer", "Teas of the world", {
      height: 520,
    });
    await sendTo(host, id, await commands.recordedMessage("plain-text-answer"));
    await playUntil(host, id, turnEnded);
    const list = () =>
      opened.doc()?.querySelector<HTMLElement>(`[aria-label="${text("session.items")}"]`);
    await expect
      .poll(() => {
        const shown = list();
        return shown === null || shown === undefined ? 0 : shown.scrollHeight - shown.clientHeight;
      })
      .toBeGreaterThan(100);
    const scroller = list();
    if (scroller !== null && scroller !== undefined) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
    }
    await expect.element(opened.window.getByRole("button", { name: /Latest/u })).toBeVisible();
    await shoot(opened, "scrolled-up-with-latest");
  });

  it("a narrow Window while a Turn runs", async () => {
    const recording = "message-into-turn";
    const host = await startHost({ recording });
    const id = await startSession(host, app, recording);
    const opened = openWindow(await addressOf(host, id), { width: 640, height: 700 });
    await expect
      .element(opened.window.getByRole("textbox", { name: text("session.messageBox") }))
      .toBeVisible();
    const [first = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, toolCallRunning);
    await expect
      .element(opened.window.getByRole("button", { name: text("session.stop") }))
      .toBeVisible();
    await shoot(opened, "narrow-window-while-a-turn-runs");
  });

  it("the card of the files a Turn changed, folded and whole", async () => {
    const recording = "plain-text-answer";
    const folder = await commands.makeRepository(
      {
        "scripts/check-records.py": `${lines(40, "check")}\n`,
        "scripts/README.md": `${lines(12, "line")}\n`,
        "docs/old-notes.md": `${lines(18, "note")}\n`,
      },
      "dm-bench",
    );
    const host = await startHost({ recording });
    const id = await startSession(host, folder, recording);
    await rename(host, id, "Tests for the scripts and a docs site");
    const opened = openWindow(await addressOf(host, id));
    await sendTo(host, id, await commands.recordedMessage(recording));
    await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    await commands.changeRepository(folder, {
      write: {
        "scripts/tests/test_check_records.py": `${lines(260, "test")}\n`,
        "scripts/README.md": `${lines(12, "line")}\n${lines(70, "more")}\n`,
        "scripts/check-records.py": `${lines(36, "check")}\n${lines(9, "fixed")}\n`,
        "docs/site/index.md": `${lines(24, "page")}\n`,
        "docs/site/style.css": `${lines(31, "rule")}\n`,
      },
      binary: ["docs/site/logo.png"],
      remove: ["docs/old-notes.md"],
    });
    await playUntil(host, id, (saved) => (saved.turns[0]?.changes ?? null) !== null);
    const showMore = opened.window.getByRole("button", {
      name: text("session.changes.showMore", { count: "3" }),
    });
    await expect.element(showMore).toBeVisible();
    await userEvent.unhover(showMore);
    await shoot(opened, "changes-card");
    await showMore.click();
    const showLess = opened.window.getByRole("button", { name: text("session.changes.showLess") });
    await expect.element(showLess).toBeVisible();
    await userEvent.unhover(showLess);
    await shoot(opened, "changes-card-whole");
  });
  it("the diff panel open beside the card", async () => {
    const { opened } = await turnChanging(
      { "scripts/check-records.py": `${lines(40, "check")}\n` },
      {
        write: {
          "scripts/tests/test_check_records.py": `${pythonTest}\n${lines(222, "    pass  #")}\n`,
          "scripts/README.md": `${lines(70, "line")}\n`,
        },
      },
    );
    await opened.window
      .getByRole("button", { name: /^scripts\/tests\/test_check_records\.py/u })
      .click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    await expect
      .element(panel.getByRole("button", { name: /^scripts\/tests\/test_check_records\.py/u }))
      .toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel");
  });

  it("the diff panel's parts for a binary file, a cut file and lines that came cut", async () => {
    const { opened } = await turnChanging(
      { "src/app.ts": `${lines(10, "const line =")}\n` },
      {
        write: {
          "src/app.ts": `${lines(130, "const line =")}\n`,
          "data/huge.csv": `${Array.from({ length: 30 }, (_, row) => `${row + 1},${"x".repeat(5000)}`).join("\n")}\n`,
        },
        binary: ["assets/logo.png"],
      },
      "A binary file and two long ones",
    );
    await opened.window.getByRole("button", { name: /^data\/huge\.csv/u }).click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    await expect.element(panel.getByRole("button", { name: /^data\/huge\.csv/u })).toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-from-a-file");
    for (const name of ["assets/logo.png", "src/app.ts"]) {
      await panel.getByRole("button", { name: new RegExp(`^${name}`, "u") }).click();
    }
    await panel.getByRole("button", { name: /^data\/huge\.csv/u }).click();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-binary-and-long");
  });

  it("the diff panel when the changes are no longer available", async () => {
    const { folder, opened } = await turnChanging(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
      "Changes whose Snapshots are gone",
    );
    await commands.removeSnapshots(folder);
    await opened.window.getByRole("button", { name: text("session.changes.show") }).click();
    await expect
      .element(opened.window.getByText(text("session.changes.unavailable")))
      .toBeVisible();
    await shoot(opened, "changes-unavailable");
  });

  it("the soft message of a fault in the sidebar", async () => {
    shell.throwing = ["sidebar"];
    const { opened } = await oneSession("plain-text-answer", "A Session beside a broken sidebar");
    await expect.element(opened.window.getByText(text("fault.sidebar"))).toBeVisible();
    await shoot(opened, "fault-sidebar");
  });

  it("the soft message of a fault in the diff panel", async () => {
    shell.throwing = ["diffPanel"];
    const { opened } = await turnChanging(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n", "b.txt": "b\n" } },
      "A Session beside a broken diff panel",
    );
    await opened.window.getByRole("button", { name: text("session.changes.show") }).click();
    await expect.element(opened.window.getByText(text("fault.diffPanel"))).toBeVisible();
    await shoot(opened, "fault-diff-panel");
  });
  it("the soft message of a fault in the main area", async () => {
    shell.throwing = ["mainArea"];
    const host = await startHost({ recording: "plain-text-answer" });
    const id = await startSession(host, app, "plain-text-answer");
    await rename(host, id, "A Session whose view is broken");
    const opened = openWindow(await addressOf(host, id));
    await expect.element(opened.window.getByText(text("fault.mainArea"))).toBeVisible();
    await shoot(opened, "fault-main-area");
  });

  it("the diff panel at a file whose lines did not fit the answer", async () => {
    const files = Array.from(
      { length: 40 },
      (_, at) => `data/part-${String(at).padStart(2, "0")}.txt`,
    );
    const { opened } = await turnChanging(
      { "a.txt": "a\n" },
      {
        write: Object.fromEntries(
          files.map((file) => [file, `${lines(1900, `${file} row`.padEnd(60, "x"))}\n`]),
        ),
      },
      "Forty large files",
    );
    await opened.window
      .getByRole("button", { name: text("session.changes.showMore", { count: "36" }) })
      .click();
    await opened.window.getByRole("button", { name: /^data\/part-39\.txt/u }).click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    await expect.element(panel.getByText(text("session.changes.leftOut"))).toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-left-out");
  });
  it("the diff panel when the Host cannot be reached, and a file whose lines were not read", async () => {
    const { host, opened } = await turnChanging(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" }, latin1: ["notes-latin1.txt"] },
      "A Host that went away",
    );
    await opened.window.getByRole("button", { name: /^notes-latin1\.txt/u }).click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    await expect.element(panel.getByText(text("session.changes.unread"))).toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-unread");
    await panel.getByRole("button", { name: text("session.changes.close") }).click();
    await expect.poll(() => panel.query()).toBeNull();
    await commands.stopHost(host.url);
    await opened.window.getByRole("button", { name: text("session.changes.show") }).click();
    await expect.element(panel.getByText(text("session.changes.unreachable"))).toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-unreachable");
  });
  it("the diff panel from Show changes with every part open, and a long part shown whole", async () => {
    const { opened } = await turnChanging(
      { "src/app.ts": `${lines(10, "const line =")}\n`, "README.md": "# App\n" },
      {
        write: {
          "src/app.ts": `${lines(130, "const line =")}\n`,
          "README.md": "# App\n\nRun it with pnpm dev.\n",
        },
      },
      "Every part open",
    );
    await opened.window.getByRole("button", { name: text("session.changes.show") }).click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    const showAll = panel.getByRole("button", {
      name: text("session.diff.showAll", { lines: "123" }),
    });
    await expect.element(showAll).toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-every-part-open");
    await showAll.click();
    const showLess = panel.getByRole("button", { name: text("session.diff.showLess") });
    await expect.element(showLess).toBeVisible();
    showLess.element().scrollIntoView({ block: "end" });
    await userEvent.unhover(panel);
    await shoot(opened, "changes-panel-long-part-whole");
  });

  it("a command in the background: running under its folded Turn, ended there, and the Turn the Harness started", async () => {
    const recording = "background-command-finished";
    const { host, id, opened } = await oneSession(recording, "Wait on a sleep in the background");
    const [first = "", second = ""] = await commands.recordedMessages(recording);
    const taskRow = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^Run sleep 8 in background/u });
    await sendTo(host, id, first);
    await playUntil(host, id, turnEnded);
    await sendTo(host, id, second);
    await playUntil(host, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect.element(opened.window.getByText("meanwhile", { exact: true })).toBeVisible();
    await expect.element(taskRow).toBeVisible();
    await shoot(opened, "background-command-running");
    await playUntil(host, id, (saved) => saved.turns.length === 3 && turnEnded(saved));
    await expect
      .element(opened.window.getByText(/^A background command finished\. Worked for/u))
      .toBeVisible();
    await shoot(opened, "background-command-reported-back");
    await taskRow.click();
    await expect.element(opened.window.getByText(/completed \(exit code 0\)$/u)).toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "background-command-ended-open");
  });

  it("a command in the background cut off by a restart of the Host", async () => {
    const recording = "background-command-finished";
    const { host, id } = await oneSession(recording, "Wait on a sleep in the background");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    await commands.stopHost(host.url);
    const again = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const opened = openWindow(await addressOf(again, id));
    await expect.element(opened.window.getByText(text("session.task.cutOff"))).toBeVisible();
    await shoot(opened, "background-command-cut-off");
  });

  it("a command in the background that failed, one that was stopped, and a Turn the Harness went on with by itself", async () => {
    const recording = "background-command-finished";
    const { host, id } = await oneSession(recording, "Wait on a sleep in the background");
    const [first = "", second = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, turnEnded);
    await sendTo(host, id, second);
    await playUntil(host, id, (saved) => saved.turns.length === 3 && turnEnded(saved));
    const restartedAs = async (closing: "failed" | "interrupted", endLine: string) => {
      await commands.stopHost(shell.host?.url ?? host.url);
      await commands.settleBackgroundTasks(
        host.dataFolder,
        id,
        closing,
        endLine,
        closing === "interrupted",
      );
      const again = await startHost({
        dataFolder: host.dataFolder,
        port: host.port,
        access: host.access,
      });
      return openWindow(await addressOf(again, id));
    };
    const failed = await restartedAs(
      "failed",
      'Background command "Run sleep 8 in background" failed with exit code 1',
    );
    await expect.element(failed.window.getByText(text("session.task.failed"))).toBeVisible();
    await shoot(failed, "background-command-failed");
    const stopped = await restartedAs(
      "interrupted",
      'Background command "Run sleep 8 in background" was stopped',
    );
    await expect.element(stopped.window.getByText(text("session.task.stopped"))).toBeVisible();
    await expect.element(stopped.window.getByText(/went on by itself\. Worked for/u)).toBeVisible();
    await shoot(stopped, "background-command-stopped-harness-went-on");
  });

  it("the todo list docked above the message box, folded and open, and its row in the Turn's work", async () => {
    const recording = "todo-list-tasks";
    const { host, id, opened } = await oneSession(
      recording,
      "Tests for the scripts and a docs site",
    );
    const [first = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, (saved) => newestList(saved).length === 3);
    const dock = opened.window.getByRole("region", { name: text("session.todoList") });
    const line = dock.getByRole("button");
    await expect.element(line).toHaveTextContent(`${text("session.todo.open")}Write a.txt0 of 3`);
    await userEvent.unhover(line);
    await shoot(opened, "todo-list-folded-open-todo");
    await playUntil(host, id, (saved) =>
      newestList(saved).some((todo) => todo.status === "inProgress"),
    );
    await expect
      .element(line)
      .toHaveTextContent(`${text("session.todo.inProgress")}Write a.txt0 of 3`);
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await userEvent.unhover(line);
    await shoot(opened, "todo-list-folded");
    await playUntil(
      host,
      id,
      (saved) =>
        newestList(saved).some((todo) => todo.status === "done") &&
        newestList(saved).some((todo) => todo.status === "inProgress"),
    );
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect.element(dock.getByText(text("session.todo.done"))).toBeInTheDocument();
    await expect
      .poll(() => opened.doc()?.querySelector("[data-todo-dock] ul [data-slot=spinner]"))
      .not.toBeNull();
    await userEvent.unhover(line);
    await shoot(opened, "todo-list-open");
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await playUntil(host, id, turnEnded);
    await expect
      .element(line)
      .toHaveTextContent(`${text("session.todo.inProgress")}Write b.txt1 of 3`);
    await workedLineIn(opened).click();
    const rows = opened.window.getByRole("button", { name: text("session.todoList.updated") });
    await rows.last().click();
    await expect.element(rows.last()).toHaveAttribute("aria-expanded", "true");
    await userEvent.unhover(rows.last());
    await shoot(opened, "todo-list-updated");
  });

  it("the list of background tasks docked above the message box: folded with two and with one, open, a task stopping, the pickers open, and a message refused for a change that would end the tasks", async () => {
    const recording = "background-task-stopped";
    const { host, id, opened } = await oneSession(recording, "Two sleeps in the background");
    const [first = "", second = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await answerEach(host, id, new Allow({}), turnEnded);
    await sendTo(host, id, second);
    await answerEach(
      host,
      id,
      new Allow({}),
      (saved) => saved.turns.length === 2 && turnEnded(saved),
    );
    const dock = opened.window.getByRole("region", { name: text("session.backgroundTasks") });
    const line = dock.getByRole("button").first();
    await expect
      .element(line)
      .toHaveAccessibleName(text("session.backgroundTasks.running", { count: "2" }));
    await userEvent.unhover(line);
    await shoot(opened, "background-tasks-folded-two");
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await userEvent.unhover(line);
    await shoot(opened, "background-tasks-open");
    const stopFirst = opened.window.getByRole("button", {
      name: text("session.backgroundTasks.stopTask", { task: "Sleep 301 seconds in background" }),
    });
    await stopFirst.click();
    await expect.element(dock.getByText(text("session.backgroundTasks.stopping"))).toBeVisible();
    await userEvent.unhover(dock);
    await shoot(opened, "background-tasks-stopping");
    await playUntil(host, id, (saved) => openTasks(saved).length === 1);
    await line.click();
    await expect.element(line).toHaveAccessibleName("Sleep 300 seconds in background");
    await userEvent.unhover(line);
    await shoot(opened, "background-tasks-folded-one");
    const model = opened.window.getByRole("button", { name: /^Model: /u });
    await expect.element(model).toBeEnabled();
    await model.click();
    await expect
      .poll(() => opened.doc()?.querySelectorAll("[role=menuitemradio]").length ?? 0)
      .toBeGreaterThan(0);
    await shoot(opened, "background-tasks-pickers-open");
    await userEvent.keyboard("{Escape}");
    const mode = opened.window.getByRole("button", { name: /^Permission Mode: /u });
    await mode.click();
    await opened.window
      .getByRole("menuitemradio", { name: text("session.permissionMode.fullAccess"), exact: true })
      .click();
    await expect.element(mode).toHaveAccessibleName(
      text("session.option.picked", {
        option: text("session.permissionMode"),
        value: text("session.permissionMode.fullAccess"),
      }),
    );
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    await box.fill("Now write the file under Full access.");
    await expect
      .element(opened.window.getByRole("button", { name: text("session.send") }))
      .toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(opened.window.getByRole("alert"))
      .toHaveTextContent(text("session.refused.backgroundTasksRunning"));
    await expect.element(box).toHaveValue("Now write the file under Full access.");
    await userEvent.unhover(box);
    await shoot(opened, "message-refused-background-tasks-running");
  });

  it("the todo list opened while it is long, scrolling", async () => {
    const recording = "todo-list-long";
    const { host, id, opened } = await oneSession(recording, "Twelve steps");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    const dock = opened.window.getByRole("region", { name: text("session.todoList") });
    const line = dock.getByRole("button");
    await line.click();
    await expect.element(line).toHaveTextContent(`${text("session.todoList")}0 of 12`);
    await expect.element(dock.getByText("Step 12", { exact: true })).toBeInTheDocument();
    await userEvent.unhover(line);
    await shoot(opened, "todo-list-open-long");
  });

  it("the card of a Turn that changed more files than its list holds", async () => {
    const fixtures = Object.fromEntries(
      Array.from({ length: 212 }, (_, at) => [
        `tests/fixtures/case-${String(at + 1).padStart(3, "0")}.json`,
        `${lines(3, "{}")}\n`,
      ]),
    );
    const { opened } = await turnChanging(
      { "README.md": "# Fixtures\n" },
      { write: fixtures },
      "Fixtures for every parser case",
    );
    const notListed = opened.window.getByText(text("session.changes.notListed", { count: "12" }));
    await expect.element(notListed).toBeVisible();
    await userEvent.unhover(notListed);
    await shoot(opened, "changes-card-not-listed");
  });

  it("the card of a Turn cut by a restart of the Host, once the Host is back", async () => {
    const recording = "plain-text-answer";
    const folder = await commands.makeRepository(
      { "scripts/check-records.py": `${lines(40, "check")}\n` },
      "dm-bench",
    );
    const host = await startHost({ recording });
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    const id = await startSession(host, folder, recording);
    await rename(host, id, "Tests for the scripts and a docs site");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    await commands.changeRepository(folder, {
      write: {
        "scripts/check-records.py": `${lines(36, "check")}\n${lines(9, "fixed")}\n`,
        "scripts/tests/test_check_records.py": `${lines(60, "test")}\n`,
      },
    });
    await playUntil(host, id, (saved) =>
      saved.items.some((item) => item.content._tag === "AnswerText" && item.closing === null),
    );
    await commands.stopHost(host.url);
    const again = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const opened = openWindow(await addressOf(again, id));
    await expect.element(opened.window.getByText(text("session.turn.cut"))).toBeVisible();
    await expect
      .element(opened.window.getByRole("region", { name: "2 files changed" }))
      .toBeVisible();
    await shoot(opened, "changes-card-after-a-cut");
  });

  it("the line where DM Bench asked the Harness to go on, under a Turn cut by a restart of the Host", async () => {
    const recording = "continued-turn";
    const { host, id } = await oneSession(recording, "Wait for the harbour");
    const { picks } = await commands.recordedSettings(recording);
    await expect
      .poll(async () => {
        await commands.advanceClock(host.url, 1000);
        return askHost(host, (client) =>
          Effect.isSuccess(client.ChangeSessionSettings({ sessionId: id, picks })),
        );
      })
      .toBe(true);
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, (saved) =>
      saved.items.some(({ content }) => content._tag === "ToolCall"),
    );
    await commands.stopHostMovingClock(host.url);
    const again = await startHost({
      recording,
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 60_000,
    });
    const opened = openWindow(await addressOf(again, id));
    await playUntil(again, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect.element(opened.window.getByText(text("session.continued"))).toBeVisible();
    await expect.element(opened.window.getByText("harbour", { exact: true })).toBeVisible();
    await shoot(opened, "continued-after-a-restart");
  });

  it("the Changes control disabled while the Session has no changes, and enabled once a Turn changed files", async () => {
    const recording = "plain-text-answer";
    const folder = await commands.makeRepository(
      { "scripts/check-records.py": `${lines(40, "check")}\n` },
      "dm-bench",
    );
    const host = await startHost({ recording });
    const id = await startSession(host, folder, recording);
    await rename(host, id, "Tests for the scripts and a docs site");
    const opened = openWindow(await addressOf(host, id));
    await sendTo(host, id, await commands.recordedMessage(recording));
    await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
    await commands.changeRepository(folder, {
      write: {
        "scripts/tests/test_check_records.py": `${pythonTest}\n${lines(222, "    pass  #")}\n`,
        "scripts/README.md": `${lines(70, "line")}\n`,
      },
    });
    await playUntil(host, id, (saved) =>
      saved.items.some((item) => item.content._tag === "AnswerText" && item.closing === null),
    );
    await expect.element(opened.window.getByRole("heading", { name: "Teas" })).toBeVisible();
    const control = changesControlIn(opened);
    await expect.element(control).toBeDisabled();
    await shoot(opened, "changes-control-disabled");
    await playUntil(host, id, (saved) => (saved.turns[0]?.changes ?? null) !== null);
    await expect.element(control).toBeEnabled();
    await shoot(opened, "changes-control-enabled");
    await control.click();
    const panel = opened.window.getByRole("complementary", { name: text("session.changes.panel") });
    await expect
      .element(panel.getByRole("button", { name: /^scripts\/tests\/test_check_records\.py/u }))
      .toBeVisible();
    await userEvent.unhover(panel);
    await shoot(opened, "changes-control-pressed");
  });

  it("the Changes control under the pointer in a folder that is no Git repository", async () => {
    const recording = "plain-text-answer";
    const folder = await commands.makeRepository({ "notes.md": "# Notes\n" }, "weather-station");
    await commands.unmakeRepository(folder);
    const host = await startHost({ recording });
    const id = await startSession(host, folder, recording);
    await rename(host, id, "Notes for the weather station");
    const opened = openWindow(await addressOf(host, id));
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    const control = changesControlIn(opened);
    await expect.element(control).toHaveAccessibleDescription(text("session.changes.noRepository"));
    await userEvent.hover(control);
    await shoot(opened, "changes-control-unavailable-under-the-pointer");
  });

  it("the pick of Turns open in the diff panel's head, and the panel as a sheet in a narrow Window", async () => {
    const wide = await twoTurnsChanging();
    await changesControlIn(wide.opened).click();
    const pick = wide.opened.window.getByRole("combobox", { name: text("session.changes.turn") });
    await pick.click();
    await expect.element(wide.opened.window.getByRole("option").first()).toBeVisible();
    await shoot(wide.opened, "turn-pick-open");
    await commands.endHosts();

    const narrow = await twoTurnsChanging({ width: 1000 });
    await changesControlIn(narrow.opened).click();
    const sheet = narrow.opened.window.getByRole("dialog", { name: text("session.changes.panel") });
    await expect
      .element(sheet.getByRole("button", { name: /^scripts\/tests\/test_check_records\.py/u }))
      .toBeVisible();
    await userEvent.unhover(sheet);
    await shoot(narrow.opened, "changes-sheet");
    await commands.endHosts();

    const phone = await twoTurnsChanging({ width: 412 });
    await changesControlIn(phone.opened).click();
    const onPhone = phone.opened.window.getByRole("dialog", {
      name: text("session.changes.panel"),
    });
    await expect
      .element(onPhone.getByRole("button", { name: /^scripts\/tests\/test_check_records\.py/u }))
      .toBeVisible();
    await userEvent.unhover(onPhone);
    await shoot(phone.opened, "changes-sheet-phone");
  });

  it("the diff panel open in a Window as wide as the Shell opens it, beside a Project folder with a long name, under a long title and a short one", async () => {
    const { host, id, opened } = await twoTurnsChanging({
      folderName: "weather-station-sensor-readings-archive",
      startUpFrom: "picked-model",
    });
    await expect.element(opened.window.getByRole("button", { name: /^Model: /u })).toBeVisible();
    await expect
      .element(opened.window.getByRole("button", { name: /^Thinking level: /u }))
      .toBeVisible();
    await changesControlIn(opened).click();
    await expect
      .element(opened.window.getByRole("complementary", { name: text("session.changes.panel") }))
      .toBeVisible();
    await expect
      .element(opened.window.getByRole("heading", { name: text("frame.openProject") }))
      .toHaveAttribute("title", expect.stringContaining("weather-station-sensor-readings-archive"));
    await shoot(opened, "diff-panel-default-width-long-folder");
    await rename(host, id, "QA renamed via slash");
    await expect
      .element(opened.window.getByRole("heading", { level: 1 }))
      .toHaveTextContent("QA renamed via slash");
    await shoot(opened, "diff-panel-default-width-long-folder-short-title");
  });

  it("a subagent in the background: open with its own rows while no Turn runs, its permission card then, and the Turn after it", async () => {
    const recording = "background-subagent-request";
    const { host, id, opened } = await oneSession(recording, "Write a file after a sleep");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    const taskRow = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^Sleep then write a\.txt/u });
    await taskRow.click();
    await playUntil(host, id, (saved) =>
      saved.items.some(
        (item) =>
          item.subagent !== null &&
          item.content._tag === "ToolCall" &&
          item.content.tool === "Bash",
      ),
    );
    await expect.element(opened.window.getByText("sleep 6", { exact: true })).toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "background-subagent-running-open");
    await playUntil(host, id, requestWaiting);
    await expect
      .element(
        requestCard(opened).getByText(text("session.subagent", { task: "Sleep then write a.txt" })),
      )
      .toBeVisible();
    await shoot(opened, "background-subagent-request-no-turn-running");
    await answerEach(
      host,
      id,
      new Allow({}),
      (saved) => saved.turns.length === 2 && turnEnded(saved),
    );
    await expect
      .element(opened.window.getByText(/^A subagent reported back\. Worked for/u))
      .toBeVisible();
    await expect.element(opened.window.getByText("written", { exact: true })).toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "background-subagent-reported-back-open");
  });

  it("a subagent, a watch and a workflow run in the background: their rows running, and the list with each kind", async () => {
    const recording = "background-tasks-of-each-kind-stopped";
    const { host, id, opened } = await oneSession(recording, "A subagent, a watch and a workflow");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, (saved) => turnEnded(saved) && openTasks(saved).length === 3);
    for (const kind of [
      "session.task.subagent",
      "session.task.watch",
      "session.task.workflowRun",
    ] as const) {
      await expect
        .element(opened.window.getByText(new RegExp(`^${text(kind)}`, "u")).first())
        .toBeVisible();
    }
    await shoot(opened, "background-tasks-of-each-kind-running");
    const dock = opened.window.getByRole("region", { name: text("session.backgroundTasks") });
    const line = dock.getByRole("button").first();
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(() => opened.doc()?.querySelectorAll("[data-background-task] > svg").length)
      .toBe(3);
    await userEvent.unhover(line);
    await shoot(opened, "background-tasks-of-each-kind-open");
  });

  it("a command a subagent left running: its row in the list beside the others, and its card inside the subagent's card, running and once it was stopped", async () => {
    const recording = "subagent-stopped-with-its-command";
    const { host, id, opened } = await oneSession(recording, "Find the flaky tests");
    const { picks } = await commands.recordedSettings(recording);
    await untilDeclared(host, id);
    await askHost(host, (client) => client.ChangeSessionSettings({ sessionId: id, picks }));
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, (saved) => turnEnded(saved) && openTasks(saved).length === 3);
    const subagentsCard = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^Find the flaky tests/u });
    await subagentsCard.click();
    await expect
      .element(opened.window.getByRole("button", { name: /^Run the tests in watch mode/u }))
      .toBeVisible();
    const dock = opened.window.getByRole("region", { name: text("session.backgroundTasks") });
    const line = dock.getByRole("button").first();
    await line.click();
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await userEvent.unhover(line);
    await shoot(opened, "subagents-background-command-running");
    await dock
      .getByRole("button", {
        name: text("session.backgroundTasks.stopTask", { task: "Find the flaky tests" }),
      })
      .click();
    await playUntil(host, id, (saved) => openTasks(saved).length === 1 && turnEnded(saved));
    await expect
      .element(opened.window.getByText(text("session.task.stopped"), { exact: true }).nth(1))
      .toBeVisible();
    await shoot(opened, "subagents-background-command-stopped");
  });

  it("a watch and a workflow run that ended, each with the Turn after it", async () => {
    const watching = "background-watch-and-commands";
    const watched = await oneSession(watching, "Two sleeps and a watch");
    await sendTo(watched.host, watched.id, await commands.recordedMessage(watching));
    await playUntil(
      watched.host,
      watched.id,
      (saved) => saved.turns.length === 4 && turnEnded(saved),
    );
    await expect
      .element(watched.opened.window.getByText(/^A watch reported back\. Worked for/u))
      .toBeVisible();
    await shoot(watched.opened, "background-watch-reported-back");
    await commands.endHosts();
    const running = "background-workflow-run";
    const { host, id, opened } = await oneSession(running, "A workflow of one small agent");
    await sendTo(host, id, await commands.recordedMessage(running));
    await playUntil(host, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect
      .element(opened.window.getByText(/^A workflow run reported back\. Worked for/u))
      .toBeVisible();
    const taskRow = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^One small agent/u });
    await taskRow.click();
    await expect
      .element(opened.window.getByText('Dynamic workflow "One small agent" completed'))
      .toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "background-workflow-run-reported-back-open");
  });

  it("a subagent in the background stopped from the card of its request while no Turn runs", async () => {
    const recording = "background-subagent-request-stopped";
    const { host, id, opened } = await oneSession(recording, "Write a file after a sleep");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await answerEach(host, id, new Allow({}), turnEnded);
    await playUntil(host, id, (saved) => turnEnded(saved) && requestWaiting(saved));
    await requestCard(opened)
      .getByRole("button", { name: text("session.stop") })
      .click();
    await playUntil(
      host,
      id,
      (saved) => openTasks(saved).length === 0 && saved.turns.length === 2 && turnEnded(saved),
    );
    await noRequestCardIn(opened);
    const taskRow = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^Sleep then write a\.txt/u });
    await expect
      .element(taskRow.getByText(text("session.task.stopped"), { exact: true }))
      .toBeVisible();
    await taskRow.click();
    await expect.element(opened.window.getByText("sleep 8", { exact: true })).toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "background-subagent-stopped-from-its-request");
  });

  it("a Turn stopped while a subagent and a command it started ran in the background, both stopped under it, folded and with the subagent open", async () => {
    const recording = "background-turn-stopped";
    const { host, id, opened } = await oneSession(recording, "Two sleeps and a count");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, (saved) => openTasks(saved).length === 2);
    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    await playUntil(host, id, (saved) => turnEnded(saved) && openTasks(saved).length === 0);
    await expect.element(opened.window.getByText(text("session.turn.stopped"))).toBeVisible();
    await expect
      .poll(() =>
        opened.window.getByRole("region", { name: text("session.backgroundTasks") }).query(),
      )
      .toBeNull();
    const items = opened.window.getByRole("region", { name: text("session.items") });
    const subagentRow = items.getByRole("button", { name: /^Run sleep 300 then reply/u });
    const commandRow = items.getByRole("button", { name: /^Sleep 301 seconds in background/u });
    for (const row of [subagentRow, commandRow]) {
      await expect
        .element(row.getByText(text("session.task.stopped"), { exact: true }))
        .toBeVisible();
    }
    await shoot(opened, "turn-stopped-with-its-background-tasks");
    await subagentRow.click();
    await expect.element(subagentRow).toHaveAttribute("aria-expanded", "true");
    await userEvent.unhover(subagentRow);
    await shoot(opened, "turn-stopped-background-subagent-open");
  });

  it("the soft message of a fault in an opened Background Task's card", async () => {
    shell.throwing = ["taskCard"];
    const recording = "background-subagent-request";
    const { host, id, opened } = await oneSession(recording, "Write a file after a sleep");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, turnEnded);
    const taskRow = opened.window
      .getByRole("region", { name: text("session.items") })
      .getByRole("button", { name: /^Sleep then write a\.txt/u });
    await taskRow.click();
    await expect.element(opened.window.getByText(text("fault.taskCard"))).toBeVisible();
    await userEvent.unhover(taskRow);
    await shoot(opened, "fault-task-card");
  });

  it("the menu of Slash Commands in a new Session: open, narrowed with a row moved to, with no match, and a Slash Command sent", async () => {
    const recording = "slash-commands";
    const host = await startHost({ recording });
    const id = await startSession(host, app, recording);
    const opened = openWindow(await addressOf(host, id));
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    const { harness } = await askHost(host, (client) => client.DescribeHost());
    const offered = text("session.messageBox.placeholderWithSlashCommands", {
      harness: harness?.name ?? "",
    });
    for (let step = 0; step < 600 && box.query()?.getAttribute("placeholder") !== offered;) {
      await commands.advanceClock(host.url, 100);
      step += 1;
    }
    await expect.element(box).toHaveAttribute("placeholder", offered);
    const menu = opened.window.getByRole("listbox", { name: text("session.slashCommands") });

    await box.fill("/");
    await expect.element(menu).toBeVisible();
    await shoot(opened, "slash-menu-open");

    await box.fill("/con");
    await expect
      .element(menu.getByRole("option").first())
      .toHaveTextContent("/contextShow current context usage");
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(opened.window.getByRole("option", { selected: true }))
      .toHaveTextContent("/configkey=valueSet a setting by key");
    await shoot(opened, "slash-menu-narrowed");

    await box.fill("/hooks");
    await expect
      .poll(() => opened.doc()?.querySelector("[role=option] span")?.textContent)
      .toBe("/update-config");
    await expect.element(box).not.toHaveAttribute("aria-activedescendant");
    await shoot(opened, "slash-menu-only-descriptions");

    await box.fill("/no-such-command-here");
    await expect
      .element(
        opened.window.getByText(
          text("session.slashCommands.noMatch", { typed: "no-such-command-here" }),
        ),
      )
      .toBeVisible();
    await shoot(opened, "slash-menu-no-match");

    await box.fill("/scratch-greeting Ada");
    await userEvent.keyboard("{Enter}");
    await playUntil(host, id, turnEnded);
    await expect.element(opened.window.getByText("hello Ada")).toBeVisible();
    await expect.element(box).toHaveAttribute("placeholder", offered);
    await shoot(opened, "slash-command-sent");
  });

  it("thumbnails of images attached in the message box: one stored, one on its way and one that failed", async () => {
    const recording = "image-described";
    const { opened } = await oneSession(recording, "Tests for the scripts and a docs site");
    const view = opened.doc()?.defaultView;
    let letGo: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    if (view !== null && view !== undefined) {
      const fetchOfThePage = view.fetch.bind(view);
      let stored = 0;
      view.fetch = async (input, init) => {
        if (init?.method === "POST" && String(input).endsWith("/images")) {
          stored += 1;
          if (stored === 2) {
            await held;
          }
          if (stored === 3) {
            throw new TypeError("Failed to fetch");
          }
        }
        return fetchOfThePage(input, init);
      };
    }
    const pictures = [
      { name: "check-records-output.png", base64: await drawnPicture(640, 400, "#2563eb") },
      { name: "pytest-run.png", base64: await drawnPicture(640, 400, "#16a34a") },
      { name: "readme-table.png", base64: await drawnPicture(640, 400, "#dc2626") },
    ];

    pickFiles(opened, pictures.slice(0, 1));
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored"]);
    pickFiles(opened, pictures.slice(1, 2));
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored", "Uploading"]);
    pickFiles(opened, pictures.slice(2));
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored", "Uploading", "Failed"]);
    await opened.window
      .getByRole("textbox", { name: text("session.messageBox") })
      .fill("What do these screenshots show went wrong?");
    await shoot(opened, "attached-thumbnails");
    letGo?.();
  });

  it("images attached before the page was loaded: one shown from the Host, and one the Host no longer has", async () => {
    const { host, id, opened } = await oneSession(
      "image-described",
      "Tests for the scripts and a docs site",
    );
    pickFiles(opened, [
      { name: "check-records-output.png", base64: await drawnPicture(640, 400, "#2563eb") },
      { name: "pytest-run.png", base64: await drawnPicture(640, 400, "#16a34a") },
    ]);
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored", "Stored"]);
    await opened.window
      .getByRole("textbox", { name: text("session.messageBox") })
      .fill("What do these screenshots show went wrong?");
    await expect.poll(async () => (await imagesKeptOf(id)).length).toBe(2);
    await commands.removeStoredImage(host.dataFolder, (await imagesKeptOf(id))[1] ?? "");

    const again = openWindow(await addressOf(host, id));
    await expect
      .element(
        again.window.getByRole("img", {
          name: text("session.message.imageNotShown", {
            reason: text("session.image.notFound"),
          }),
        }),
      )
      .toBeVisible();
    await expect.poll(() => drawnWidthIn(again, "check-records-output.png")).toBeGreaterThan(0);
    await shoot(again, "attached-image-not-shown");
  });

  it("an image attached before the page was loaded, while it is read from the Host", async () => {
    const { host, id, opened } = await oneSession(
      "image-described",
      "Tests for the scripts and a docs site",
    );
    const name = "check-records-output.png";
    pickFiles(opened, [{ name, base64: await drawnPicture(640, 400, "#2563eb") }]);
    await opened.window
      .getByRole("textbox", { name: text("session.messageBox") })
      .fill("What does this screenshot show went wrong?");
    await expect.poll(async () => (await imagesKeptOf(id)).length).toBe(1);
    let letGo: (() => void) | undefined;
    shell.imageReads = new Promise<void>((resolve) => {
      letGo = resolve;
    });

    const again = openWindow(await addressOf(host, id));
    await expect
      .poll(() => again.doc()?.querySelector(`[aria-label="${name}"]`)?.getAttribute("aria-busy"))
      .toBe("true");
    await shoot(again, "attached-image-loading");

    letGo?.();
    await expect.poll(() => drawnWidthIn(again, name)).toBeGreaterThan(0);
  });

  it("a message that was not sent, back in the message box with its image, and the line that says so", async () => {
    const { host, id, opened } = await oneSession(
      "plain-text-answer",
      "Tests for the scripts and a docs site",
    );
    await sendTo(host, id, await commands.recordedMessage());
    await playUntil(host, id, turnEnded);
    await expect
      .poll(() => opened.doc()?.querySelector("[data-kind=AnswerText]") ?? null)
      .not.toBeNull();
    pickFiles(opened, [
      { name: "check-records-output.png", base64: await drawnPicture(640, 400, "#2563eb") },
    ]);
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored"]);
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    await box.fill("What does this screenshot show went wrong?");
    await commands.stopHost(host.url);
    await userEvent.keyboard("{Enter}");

    await expect
      .element(opened.window.getByRole("alert"))
      .toHaveTextContent(text("session.notSent.unreachable"));
    await expect.element(box).toHaveValue("What does this screenshot show went wrong?");
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored"]);
    await shoot(opened, "message-not-sent");
  });

  it("a picked file that is not attached, with why above the message box", async () => {
    const { opened } = await oneSession("image-described", "Tests for the scripts and a docs site");

    pickFiles(opened, [
      { name: "check-records-output.png", base64: await drawnPicture(640, 400, "#2563eb") },
      { name: "notes.png", base64: btoa("Just words, named as if they were a picture.") },
    ]);

    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored"]);
    await expect.element(opened.window.getByText(/^notes\.png is not attached/u)).toBeVisible();
    await shoot(opened, "image-not-attached");
  });

  it("a picked file of a wrong type and one past 10 MiB, each with its reason above the message box", async () => {
    const { opened } = await oneSession("image-described", "Tests for the scripts and a docs site");
    pickFiles(opened, [
      { name: "check-records-output.png", base64: await drawnPicture(640, 400, "#2563eb") },
      { name: "pytest-run.png", base64: await drawnPicture(640, 400, "#16a34a") },
    ]);
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored", "Stored"]);

    dropFiles(opened, [
      { name: "release-notes.pdf", bytes: new TextEncoder().encode("%PDF-1.7 release notes") },
      { name: "full-page-capture.png", bytes: pngOfSize(10 * 1024 * 1024 + 1) },
    ]);

    await expect
      .element(opened.window.getByText(/^release-notes\.pdf is not attached/u))
      .toBeVisible();
    await expect
      .element(opened.window.getByText(/^full-page-capture\.png is not attached/u))
      .toBeVisible();
    await shoot(opened, "image-refused-type-and-size");
  });

  it("a 21st image, and images past 80 MiB together, each with its reason above the message box", async () => {
    const { opened } = await oneSession("image-described", "Tests for the scripts and a docs site");
    const picture = await drawnPicture(320, 200, "#2563eb");
    pickFiles(
      opened,
      Array.from({ length: 20 }, (_, place) => ({
        name: `step-${String(place + 1).padStart(2, "0")}.png`,
        base64: picture,
      })),
    );
    await expect.poll(() => thumbnailStates(opened)).toHaveLength(20);
    await expect
      .poll(() => thumbnailStates(opened).every((state) => state === "Stored"))
      .toBe(true);

    pasteFiles(opened, [{ name: "step-21.png", bytes: bytesOf(picture) }]);

    await expect.element(opened.window.getByText(/^step-21\.png is not attached/u)).toBeVisible();
    await shoot(opened, "image-refused-21st");

    const { opened: large } = await oneSession("image-described", "Scans of the delivery notes");
    const scan = pngOfSize(10 * 1024 * 1024, bytesOf(await drawnPicture(640, 400, "#16a34a")));
    dropFiles(
      large,
      Array.from({ length: 8 }, (_, place) => ({ name: `scan-${place + 1}.png`, bytes: scan })),
    );
    await expect
      .poll(() => thumbnailStates(large), { timeout: 60_000 })
      .toEqual(Array.from({ length: 8 }, () => "Stored"));
    pickFiles(large, [{ name: "scan-9.png", base64: picture }]);
    await expect.element(large.window.getByText(/^scan-9\.png is not attached/u)).toBeVisible();
    await shoot(large, "image-refused-together");
  });

  it("a pasted image refused where the Harness takes no images, with why above the message box", async () => {
    const host = await startHost({ recording: "image-described", withoutCapabilities: true });
    const id = await startSession(host, app, "image-described");
    await rename(host, id, "Tests for the scripts and a docs site");
    const opened = openWindow(await addressOf(host, id));
    await expect
      .element(opened.window.getByRole("textbox", { name: text("session.messageBox") }))
      .toBeVisible();

    pasteFiles(opened, [
      { name: "check-records-output.png", bytes: bytesOf(await drawnPicture(640, 400, "#2563eb")) },
    ]);

    await expect
      .element(opened.window.getByText(/^check-records-output\.png is not attached/u))
      .toBeVisible();
    await shoot(opened, "image-refused-without-images");
  });

  it("a dropped file refused while a permission waits, with why above the request card", async () => {
    const { host, id, opened } = await oneSession("permission-allowed", "Write the notes file");
    await sendTo(host, id, await commands.recordedMessage("permission-allowed"));
    await playUntil(host, id, requestWaiting);
    await expect.element(requestCard(opened)).toBeVisible();

    dropFiles(opened, [
      { name: "release-notes.pdf", bytes: new TextEncoder().encode("%PDF-1.7 release notes") },
    ]);

    await expect
      .element(opened.window.getByText(/^release-notes\.pdf is not attached/u))
      .toBeVisible();
    await shoot(opened, "image-refused-above-request-card");
  });

  it("an image attached while a Turn runs, with Send and Stop, then sent into the Turn, shown above its message in the Turn's work, and the Turn's answer", async () => {
    const recording = "image-into-turn";
    const { host, id, opened } = await oneSession(recording, "What the checker printed");
    const [first = "", second = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, toolCallRunning);
    await expect
      .element(opened.window.getByRole("button", { name: text("session.stop") }))
      .toBeVisible();

    const [image] = await commands.recordedImages(recording);
    pickFiles(opened, [{ name: "red-circle.png", base64: image?.base64 ?? "" }]);
    await expect.poll(() => thumbnailStates(opened)).toEqual(["Stored"]);
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    await box.fill(second);
    await expect
      .element(opened.window.getByRole("button", { name: text("session.send") }))
      .toBeEnabled();
    await shoot(opened, "image-attached-while-turn-runs");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => thumbnailStates(opened)).toEqual([]);
    await expect
      .poll(
        () =>
          opened
            .doc()
            ?.querySelector<HTMLImageElement>("[data-kind=UserMessage] img[data-image-id]")
            ?.naturalWidth,
      )
      .toBeGreaterThan(0);
    await shoot(opened, "image-sent-into-running-turn");

    await playUntil(host, id, turnEnded);
    await expect
      .element(opened.window.getByText(/A solid red circle on a white background\./u))
      .toBeVisible();
    await shoot(opened, "image-sent-into-turn-answered");
  });

  it("an image of a user's message on its way from the Host, and one the Host no longer has", async () => {
    const recording = "image-described";
    const host = await startHost({ recording });
    const id = await startSession(host, app, recording);
    await rename(host, id, "What the screenshot shows");
    const [image] = await commands.recordedImages(recording);
    const stored = await Effect.runPromise(
      hostImagesOf({ url: host.url, access: Redacted.make(host.access) }).store(
        bytesOf(image?.base64 ?? ""),
      ),
    );
    await sendWithImages(host, id, await commands.recordedMessage(recording), [stored.id]);
    await playUntil(host, id, turnEnded);
    let letGo: (() => void) | undefined;
    shell.imageReads = new Promise<void>((resolve) => {
      letGo = resolve;
    });

    const loading = openWindow(await addressOf(host, id));
    await expect
      .element(loading.window.getByText("A solid red circle on a plain white background."))
      .toBeVisible();
    await expect
      .poll(() => loading.doc()?.querySelector("[data-kind=UserMessage] [role=img][aria-busy]"))
      .not.toBeNull();
    await shoot(loading, "message-image-loading");
    letGo?.();
    shell.imageReads = undefined;
    await commands.removeStoredImage(host.dataFolder, stored.id);

    const gone = openWindow(await addressOf(host, id));
    await expect
      .element(
        gone.window.getByRole("img", {
          name: text("session.message.imageNotShown", {
            reason: text("session.image.notFound"),
          }),
        }),
      )
      .toBeVisible();
    await shoot(gone, "message-image-not-shown");
  });

  it("an image above the user's message and its bubble, and an image alone without a bubble", async () => {
    const described = ["image-described", "What the screenshot shows", 1280, 800] as const;
    await shoot(await answeredWithImages(...described), "message-images");
    await commands.endHosts();
    const alone = ["image-alone", "A screenshot alone", 600, 900] as const;
    await shoot(await answeredWithImages(...alone), "message-image-alone");
  });

  it("a command DM Bench holds back, with its notice above the message box, and with the menu above the notice", async () => {
    const recording = "slash-commands";
    const { host, id, opened } = await oneSession(recording, "Tidy the sensor readings");
    const box = opened.window.getByRole("textbox", { name: text("session.messageBox") });
    await sendTo(host, id, "/scratch-greeting Ada");
    await playUntil(host, id, turnEnded);
    await expect.element(opened.window.getByText("hello Ada")).toBeVisible();

    await box.fill("/clear");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(opened.window.getByText(text("session.commandHeldBack", { command: "clear" })))
      .toBeVisible();
    await shoot(opened, "command-held-back");
    await commands.endHosts();

    const withOwn = await oneSession(recording, "Tidy the sensor readings", {
      usersOwnCommands: ["new-feature"],
    });
    await untilDeclared(withOwn.host, withOwn.id, ({ slashCommands }) =>
      slashCommands.some((command) => command.name === "new-feature"),
    );
    const ownBox = withOwn.window.getByRole("textbox", { name: text("session.messageBox") });
    await ownBox.fill("/new");
    await expect
      .element(withOwn.window.getByText(text("session.commandHeldBack", { command: "new" })))
      .toBeVisible();
    const doc = () => withOwn.opened.doc();
    await expect
      .poll(() =>
        [...(doc()?.querySelectorAll("[role=option]") ?? [])].map(
          (row) => row.querySelector("span")?.textContent,
        ),
      )
      .toEqual(["/new-feature"]);
    await expect
      .poll(() => {
        const menu = doc()
          ?.querySelector(`[role=listbox][aria-label="${text("session.slashCommands")}"]`)
          ?.getBoundingClientRect();
        const notice = doc()?.querySelector("[data-held-back]")?.getBoundingClientRect();
        return menu !== undefined && notice !== undefined && menu.bottom <= notice.top;
      })
      .toBe(true);
    await shoot(withOwn.opened, "command-held-back-beside-the-menu");
  });

  it("the line across the conversation where the Harness compacted it, and what /context printed", async () => {
    const compacted = await oneSession("slash-compact", "Reading the sensor log");
    const [first = "", compact = "", after = ""] = await commands.recordedMessages("slash-compact");
    for (const [place, message] of [first, compact, after].entries()) {
      await sendTo(compacted.host, compacted.id, message);
      await playUntil(
        compacted.host,
        compacted.id,
        (saved) => turnEnded(saved) && saved.turns.length === place + 1,
      );
    }
    await expect
      .element(
        compacted.window.getByText(
          text("session.compactedTokens", { before: "25k", after: "8.5k" }),
        ),
      )
      .toBeVisible();
    await shoot(compacted.opened, "compaction-line");

    const context = await oneSession("slash-context", "How full is the context");
    await sendTo(context.host, context.id, "/context");
    await playUntil(context.host, context.id, turnEnded);
    await expect
      .element(context.window.getByRole("heading", { name: "Context Usage" }))
      .toBeVisible();
    await shoot(context.opened, "command-printed");
  });
});

const queueTo = async (
  host: RunningHost,
  sessionId: SessionId,
  messages: ReadonlyArray<{ readonly text: string; readonly images?: ReadonlyArray<string> }>,
) => {
  for (const message of messages) {
    const itemId = SessionItemId.make(crypto.randomUUID());
    await askHost(host, (client) =>
      client.SendMessage({ sessionId, itemId, queue: true, ...message }),
    );
  }
};

const queueOf = ({ window }: OpenedWindow) =>
  window.getByRole("region", { name: text("session.queue") });

const headOfQueue = (opened: OpenedWindow) => queueOf(opened).getByRole("button").first();

const linedUp = [
  {
    text: "Then run the whole test suite, and where a test fails, tell me first which one and why before you change anything in the code it covers, please.",
  },
  { text: "/compact keep the decisions" },
  { text: "Update the changelog.\nOne line per change, the newest first." },
];

const sessionAtWork = async (recording = "message-into-turn") => {
  const session = await oneSession(recording, "Tests for the scripts and a docs site");
  const [first = ""] = await commands.recordedMessages(recording);
  await sendTo(session.host, session.id, first);
  await playUntil(session.host, session.id, toolCallRunning);
  return session;
};

describe("the queue above the message box, in Light and Dark", () => {
  it("open, with a message shown whole, folded, and paused", async () => {
    const { host, id, opened, window } = await sessionAtWork();
    const { store } = hostImagesOf({ url: host.url, access: Redacted.make(host.access) });
    const stored = async (accent: string) =>
      (await Effect.runPromise(store(bytesOf(await drawnPicture(640, 400, accent))))).id;
    const pictures = [await stored("#2563eb"), await stored("#16a34a")];
    await queueTo(host, id, [
      ...linedUp,
      { text: "Compare these two screenshots.", images: pictures },
      { text: "", images: pictures.slice(1) },
    ]);
    await expect.element(queueOf(opened)).toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-open");

    await queueOf(opened)
      .getByRole("button", { name: text("session.queue.showWhole") })
      .first()
      .click();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-message-shown-whole");
    await queueOf(opened)
      .getByRole("button", { name: text("session.queue.showLess") })
      .click();

    await headOfQueue(opened).click();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-folded");
    await headOfQueue(opened).click();

    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    await playUntil(host, id, turnEnded);
    await expect.element(headOfQueue(opened)).toHaveTextContent(text("session.queue.paused"));
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-paused");
    await headOfQueue(opened).click();
    await expect
      .element(queueOf(opened).getByRole("button", { name: text("session.queue.resume") }))
      .toBeEnabled();
    await expect
      .element(queueOf(opened).getByRole("button", { name: text("session.queue.clearAll") }))
      .toBeEnabled();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-paused-folded");
  });

  it("with a row's controls, by pointer and by keyboard, with one being edited, and after the edited one was sent", async () => {
    const { host, id, opened, window } = await sessionAtWork();
    const { store } = hostImagesOf({ url: host.url, access: Redacted.make(host.access) });
    const picture = bytesOf(await drawnPicture(640, 400, "#2563eb"));
    const image = (await Effect.runPromise(store(picture))).id;
    const [, second = ""] = await commands.recordedMessages("message-into-turn");
    const withPicture = "Compare this screenshot with the page.";
    await queueTo(host, id, [...linedUp, { text: withPicture, images: [image] }, { text: second }]);
    const rowOf = (message: string) =>
      queueOf(opened).getByRole("listitem").filter({ hasText: message });
    const controlOf = (message: string, control: "edit" | "moveUp" | "remove") =>
      rowOf(message).getByRole("button", { name: text(`session.queue.${control}`) });
    const untilControlsShow = (message: string) =>
      expect
        .poll(() => {
          const tools = controlOf(message, "edit").element().parentElement;
          return tools === null ? undefined : getComputedStyle(tools).opacity;
        })
        .toBe("1");
    const [long = ""] = linedUp.map((message) => message.text);
    await userEvent.hover(rowOf(long));
    await untilControlsShow(long);
    await shoot(opened, "queue-row-controls");

    await rowOf(long)
      .getByRole("button", { name: text("session.queue.showWhole") })
      .click();
    await expect
      .element(rowOf(long).getByRole("button", { name: text("session.queue.showLess") }))
      .toBeVisible();
    await untilControlsShow(long);
    await shoot(opened, "queue-row-controls-shown-whole");
    await rowOf(long)
      .getByRole("button", { name: text("session.queue.showLess") })
      .click();

    await userEvent.hover(window.getByRole("banner"));
    controlOf("/compact", "remove").element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(controlOf("/compact", "moveUp")).toHaveFocus();
    await untilControlsShow("/compact");
    await shoot(opened, "queue-row-controls-by-keyboard");

    const edit = async (message: string) => {
      await userEvent.hover(rowOf(message));
      await controlOf(message, "edit").click();
    };
    const box = window.getByRole("textbox", { name: text("session.messageBox") });
    await edit(withPicture);
    await box.fill(`${withPicture} Say first what differs.`);
    await userEvent.hover(window.getByRole("banner"));
    await expect.element(window.getByRole("img", { name: /Image 1/u })).toBeVisible();
    await shoot(opened, "queue-row-editing");
    await rowOf(withPicture)
      .getByRole("button", { name: text("session.queue.cancelEdit") })
      .click();
    await edit(second);
    await box.fill(`${second} Say it in capitals.`);

    const saved = await savedSession(host, id);
    const messageId = saved?.queue.messages.find((message) => message.text === second)?.id;
    await askHost(host, (client) =>
      client.SendQueuedNow({
        sessionId: id,
        messageId: messageId ?? expect.fail("The message is not queued."),
      }),
    );
    await expect
      .element(window.getByText(text("session.queue.notice.editKept"), { exact: true }))
      .toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-edited-message-sent");
  });

  it("cleared, with one message that had been sent and an edit that is kept", async () => {
    const recording = "stopped-turn";
    const { host, id, opened, window } = await oneSession(
      recording,
      "Tests for the scripts and a docs site",
    );
    const [first = "", second = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, answerStreams);
    const [, , changelog = { text: "" }] = linedUp;
    await queueTo(host, id, [changelog, { text: second }]);
    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    const stopped = await playUntil(host, id, turnEnded);
    const messageId = stopped.queue.messages.find((message) => message.text === second)?.id;
    const box = window.getByRole("textbox", { name: text("session.messageBox") });
    await box.fill("Then open the docs site and check its links.");
    const row = queueOf(opened).getByRole("listitem").first();
    await userEvent.hover(row);
    await row.getByRole("button", { name: text("session.queue.edit") }).click();
    await expect.element(box).toHaveValue(changelog.text);
    await box.fill(`${changelog.text} Link each to its ticket.`);

    const onItsWay = new Array<() => void>();
    shell.onItsWay = onItsWay;
    await queueOf(opened)
      .getByRole("button", { name: text("session.queue.clearAll") })
      .click();
    await expect.poll(() => onItsWay.length).toBeGreaterThan(1);
    await askHost(host, (client) =>
      client.SendQueuedNow({
        sessionId: id,
        messageId: messageId ?? expect.fail("The message is not queued."),
      }),
    );
    shell.onItsWay = undefined;
    for (const goes of onItsWay) {
      goes();
    }
    await expect
      .element(
        window.getByText(text("session.queue.notice.someAlreadySentEditKept"), { exact: true }),
      )
      .toBeVisible();
    await playUntil(host, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect.element(queueOf(opened)).not.toBeInTheDocument();
    await expect
      .element(window.getByRole("button", { name: text("session.stop"), exact: true }))
      .not.toBeInTheDocument();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-cleared-one-sent-edit-kept");
  });

  it("with Send now refused while a request waits", async () => {
    const recording = "background-task-stopped";
    const { host, id, opened, window } = await oneSession(
      recording,
      "Two sleeps in the background",
    );
    const [first = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, requestWaiting);
    await queueTo(host, id, linedUp.slice(1));
    await queueOf(opened)
      .getByRole("button", { name: text("session.queue.sendNow") })
      .first()
      .click();
    await expect.element(window.getByRole("alert")).toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-send-now-refused");
  });

  it("a message being saved", async () => {
    const { host, id, opened, window } = await sessionAtWork();
    await queueTo(host, id, linedUp.slice(0, 2));
    await expect.element(queueOf(opened)).toBeVisible();
    shell.sendsNothing = true;
    await window
      .getByRole("textbox", { name: text("session.messageBox") })
      .fill("Then open the docs site and check its links.");
    await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
    await userEvent.hover(window.getByRole("banner"));
    await expect.element(queueOf(opened).getByText(text("session.queue.saving"))).toBeVisible();
    await shoot(opened, "queue-message-being-saved");
  });

  it("long, scrolling", async () => {
    const { host, id, opened, window } = await sessionAtWork();
    await queueTo(host, id, [
      ...linedUp,
      ...Array.from({ length: 14 }, (_, at) => ({ text: `Go through part ${at + 1} of the docs` })),
    ]);
    await expect.poll(() => opened.doc()?.querySelectorAll("[data-queued]").length ?? 0).toBe(17);
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-long");
  });

  it("under the background tasks' line, with a row that says why it waits for them", async () => {
    const recording = "background-task-stopped";
    const { host, id, opened, window } = await oneSession(
      recording,
      "Two sleeps in the background",
    );
    const [first = ""] = await commands.recordedMessages(recording);
    await sendTo(host, id, first);
    await playUntil(host, id, requestWaiting);
    await queueTo(host, id, linedUp.slice(0, 2));
    await askHost(host, (client) =>
      client.ChangeSessionSettings({ sessionId: id, permissionMode: "fullAccess" }),
    );
    await expect.element(requestCard(opened)).toBeVisible();
    await expect.element(queueOf(opened)).toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-above-request-card");
    await answerEach(host, id, new Allow({}), (saved) => saved.queue.held);
    await expect
      .element(queueOf(opened).getByText(text("session.queue.waitsForBackgroundTasks")))
      .toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-waits-for-background-tasks");
  });

  it("under the todo list's line", async () => {
    const recording = "todo-list-long";
    const { host, id, opened, window } = await oneSession(recording, "Twelve steps");
    await sendTo(host, id, await commands.recordedMessage(recording));
    await playUntil(host, id, (saved) =>
      saved.items.some((item) => item.content._tag === "TodoList"),
    );
    await queueTo(host, id, linedUp.slice(0, 2));
    await expect.element(queueOf(opened)).toBeVisible();
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queue-under-todo-list");
  });

  it("paused, below a Queued Message that went to no Harness", async () => {
    const recording = "second-turn";
    const { host, id, opened, window } = await oneSession(recording, "Tests for the scripts");
    const [first = ""] = await commands.recordedMessages(recording);
    const { store } = hostImagesOf({ url: host.url, access: Redacted.make(host.access) });
    const picture = bytesOf(await drawnPicture(640, 400, "#2563eb"));
    const image = (await Effect.runPromise(store(picture))).id;
    await sendTo(host, id, first);
    await queueTo(host, id, [
      { text: "Compare this screenshot with the page.", images: [image] },
      ...linedUp.slice(1),
    ]);
    await commands.removeStoredImage(host.dataFolder, image);
    await playUntil(host, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect
      .element(window.getByText(text("session.refused.imageNotFound"), { exact: true }))
      .toBeVisible();
    await expect.element(headOfQueue(opened)).toHaveTextContent(text("session.queue.paused"));
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queued-message-not-sent");
  });

  it("paused, below a Queued Message whose Turn could not start as the Harness is missing", async () => {
    const { host, id } = await sessionAtWork();
    await queueTo(host, id, [{ text: "Then run the linter." }, ...linedUp.slice(1)]);
    await askHost(host, (client) => client.StopTurn({ sessionId: id }));
    await playUntil(host, id, turnEnded);
    await commands.stopHost(host.url);
    const again = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      harnessMissing: true,
    });
    const opened = openWindow(await addressOf(again, id));
    const { window } = opened;
    await queueOf(opened)
      .getByRole("button", { name: text("session.queue.resume") })
      .click();
    await playUntil(again, id, (saved) => saved.turns.length === 2 && turnEnded(saved));
    await expect.element(window.getByText(text("session.message.notSent"))).toBeVisible();
    await expect.element(headOfQueue(opened)).toHaveTextContent(text("session.queue.paused"));
    await userEvent.hover(window.getByRole("banner"));
    await shoot(opened, "queued-message-turn-not-started");
  });
});

const sidebarOf = ({ window }: OpenedWindow) =>
  window.getByRole("navigation", { name: text("frame.sidebar") });

const switchIn = (
  { window }: OpenedWindow,
  name:
    | "settings.notifications"
    | "settings.projectTrust"
    | "settings.continueCutTurns"
    | "settings.loginShellEnvironment",
) => window.getByRole("switch", { name: text(name) });

describe("the Settings page, in Light and Dark", () => {
  const recording = "plain-text-answer";
  const threeProjects = async () => {
    const host = await startHost({ recording });
    const titled = async (folder: string, title: string) => {
      const id = await startSession(host, folder, recording);
      await rename(host, id, title);
      return id;
    };
    await titled(app, "Tests for the scripts and a docs site");
    const shown = await titled(app, "Rename Thread to Session everywhere");
    await titled(site, "Move the sensor readings to SQLite");
    await titled(recipes, "Print layout for A5 cards");
    const opened = openWindow(await addressOf(host, shown));
    await expect
      .element(opened.window.getByRole("textbox", { name: text("session.messageBox") }))
      .toBeVisible();
    return { host, opened };
  };

  it("the gear at the sidebar's foot, a Project's menu open, the page at a Project, its switch locked, and the page with both rows", async () => {
    const { host, opened } = await threeProjects();
    await shoot(opened, "sidebar-foot-gear");

    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.projectMenu", { project: "weather-station" }) })
      .click();
    await expect
      .element(opened.window.getByRole("menuitem", { name: text("frame.projectSettings") }))
      .toBeVisible();
    await shoot(opened, "project-menu-open");
    await opened.window.getByRole("menuitem", { name: text("frame.projectSettings") }).click();
    await expect
      .element(opened.window.getByRole("heading", { name: "weather-station" }))
      .toBeVisible();
    await expect.element(switchIn(opened, "settings.projectTrust")).toBeChecked();
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "project-settings-on");

    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    await expect.element(switchIn(opened, "settings.projectTrust")).toBeDisabled();
    await expect.element(switchIn(opened, "settings.projectTrust")).not.toBeChecked();
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "project-settings-locked");
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: true }));

    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    await expect.element(switchIn(opened, "settings.notifications")).toBeChecked();
    await expect.element(switchIn(opened, "settings.projectTrust")).toBeChecked();
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-page");
  });

  it("the page with both switches off", async () => {
    const { host, opened } = await threeProjects();
    await askHost(host, (client) =>
      client.ChangeBenchSettings({ notifications: false, projectTrust: false }),
    );

    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    for (const name of ["settings.notifications", "settings.projectTrust"] as const) {
      await expect.element(switchIn(opened, name)).not.toBeChecked();
      await expect.element(switchIn(opened, name)).toBeEnabled();
    }
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-page-off");
  });

  it("the row of the idle time, closed and with its eight choices open", async () => {
    const { opened } = await threeProjects();
    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    const idleTime = opened.window.getByRole("combobox", { name: text("settings.idleTime") });
    await expect.element(idleTime).toHaveTextContent(text("settings.idleTime.30"));
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-idle-time");

    await idleTime.click();
    await expect.poll(() => opened.window.getByRole("option").elements().length).toBe(8);
    await userEvent.hover(
      opened.window.getByRole("option", { name: text("settings.idleTime.60") }),
    );
    await shoot(opened, "settings-idle-time-open");
  });

  it("the row of what Enter does while a Turn runs, closed and with its two choices open", async () => {
    const { opened } = await threeProjects();
    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    const enter = opened.window.getByRole("combobox", { name: text("settings.enter") });
    await expect.element(enter).toHaveTextContent(text("settings.enter.send"));
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-enter");

    await enter.click();
    await expect.poll(() => opened.window.getByRole("option").elements().length).toBe(2);
    await userEvent.hover(
      opened.window.getByRole("option", { name: text("settings.enter.queue") }),
    );
    await shoot(opened, "settings-enter-open");
  });

  it("the row of going on after a restart, with its switch on", async () => {
    const { opened } = await threeProjects();
    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    const goesOn = switchIn(opened, "settings.continueCutTurns");
    await expect.element(goesOn).toBeChecked();
    goesOn.element().scrollIntoView({ block: "center" });
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-continue-cut-turns");
  });

  it("the row of the login shell's environment, with its switch on and off", async () => {
    const { opened } = await threeProjects();
    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    const environment = switchIn(opened, "settings.loginShellEnvironment");
    await expect.element(environment).toBeChecked();
    environment.element().scrollIntoView({ block: "center" });
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-login-shell-environment");

    await environment.click();
    await expect.element(environment).not.toBeChecked();
    environment.element().blur();
    await userEvent.hover(opened.window.getByRole("banner"));
    await shoot(opened, "settings-login-shell-environment-off");
  });

  it("the soft message of a fault in the Settings page", async () => {
    shell.throwing = ["settingsPage"];
    const { opened } = await threeProjects();
    await sidebarOf(opened)
      .getByRole("button", { name: text("frame.settings") })
      .click();
    await expect.element(opened.window.getByText(text("fault.settingsPage"))).toBeVisible();
    await userEvent.hover(opened.window.getByText(text("fault.settingsPage")));
    await shoot(opened, "fault-settings-page");
  });
});

const drawnPicture = async (width: number, height: number, accent: string): Promise<string> => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The page draws no picture.");
  }
  context.fillStyle = "#f4f4f5";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#ffffff";
  context.fillRect(width * 0.06, height * 0.08, width * 0.88, height * 0.84);
  context.fillStyle = accent;
  context.fillRect(width * 0.1, height * 0.14, width * 0.4, height * 0.07);
  context.fillStyle = "#d4d4d8";
  for (let line = 0; line < 8; line += 1) {
    context.fillRect(
      width * 0.1,
      height * (0.28 + line * 0.07),
      width * (0.75 - (line % 3) * 0.12),
      height * 0.03,
    );
  }
  return base64Of(canvas);
};

const base64Of = async (canvas: HTMLCanvasElement): Promise<string> => {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/png");
  });
  if (blob === null) {
    throw new Error("The page drew no picture.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""));
};

const drawnCircle = async (width: number, height: number): Promise<string> => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) {
    throw new Error("The page draws no picture.");
  }
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#dc1e1e";
  context.beginPath();
  context.arc(width / 2, height / 2, Math.min(width, height) * 0.3, 0, 2 * Math.PI);
  context.fill();
  return base64Of(canvas);
};

const bytesOf = (base64: string) =>
  Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);

const pickFiles = (
  { doc }: OpenedWindow,
  files: ReadonlyArray<{ readonly name: string; readonly base64: string }>,
) => {
  const picker = doc()?.querySelector<HTMLInputElement>("input[type=file]");
  if (picker === null || picker === undefined) {
    throw new Error("The page has no file picker.");
  }
  picker.files = dataCarrying(
    files.map(({ base64, name }) => ({ name, bytes: bytesOf(base64), type: "image/png" })),
  ).files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
};

const pasteFiles = ({ doc }: OpenedWindow, files: ReadonlyArray<FileHanded>) => {
  doc()
    ?.querySelector(`textarea[aria-label="${text("session.messageBox")}"]`)
    ?.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: dataCarrying(files),
        bubbles: true,
        cancelable: true,
      }),
    );
};

const dropFiles = ({ doc }: OpenedWindow, files: ReadonlyArray<FileHanded>) => {
  const data = dataCarrying(files);
  const target = doc()?.querySelector(`[aria-label="${text("session.items")}"]`);
  target?.dispatchEvent(
    new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }),
  );
  target?.dispatchEvent(
    new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
  );
};

const drawnWidthIn = ({ doc }: OpenedWindow, name: string) =>
  doc()?.querySelector<HTMLImageElement>(`img[alt="${name}"]`)?.naturalWidth ?? 0;

const thumbnailStates = ({ doc }: OpenedWindow) =>
  [
    ...(doc()?.querySelectorAll<HTMLElement>(`[aria-label="${text("session.attached")}"] li`) ??
      []),
  ].map((thumbnail) => thumbnail.dataset["state"] ?? "");
