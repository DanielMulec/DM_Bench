import { draftsKeptOf, holdDatabase, imagesKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { describe, expect, it, vi } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import { askHost, startSessions } from "../../test-support/asking-the-host.ts";
import { dataCarrying, pngOfSize } from "../../test-support/files.ts";
import {
  draftKeptOf,
  holdStoring,
  imageFilesOf,
  pickFiles,
  theCircle,
  thumbnailsIn,
} from "../../test-support/images-on-the-page.ts";
import type { ImageFile } from "../../test-support/images-on-the-page.ts";
import { imageDescribed, imageIntoTurn, permissionAllowed } from "../../test-support/recordings.ts";
import {
  requestWaiting,
  toolRunning,
  turnEnded,
  userMessagesIn,
} from "../../test-support/saved-sessions.ts";
import { sessionInWindow, twoSessionsInWindow } from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import {
  messageBoxIn,
  regionIn,
  requestCardIn,
  rowOfProject,
  sendButtonIn,
  sendIn,
  sessionIdIn,
  site,
  switchTo,
} from "../../test-support/window-page.ts";

const imageAlone = "image-alone";

const attachButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.attach") });

const messageImagesIn = (view: Window | null) =>
  [
    ...(view?.document.querySelectorAll<HTMLImageElement>(
      "[data-kind=UserMessage] img[data-image-id]",
    ) ?? []),
  ].filter((image) => image.complete && image.naturalWidth > 0);

describe("images", () => {
  it("shows images picked through + as thumbnails, each stored on the Host, and removes one with its control", async () => {
    const { all, host, view, window } = await sessionInWindow({ recording: imageDescribed });
    const [circle] = await imageFilesOf(imageDescribed);
    if (circle === undefined) {
      throw new Error("The recording holds no image.");
    }

    const picker = view()?.document.querySelector<HTMLInputElement>("input[type=file]");
    let pickerOpened = 0;
    if (picker !== null && picker !== undefined) {
      picker.click = () => {
        pickerOpened += 1;
      };
    }
    await attachButtonIn(window).click();
    expect(pickerOpened).toBe(1);
    expect(picker?.multiple).toBe(true);
    expect(picker?.accept).toBe("image/png,image/jpeg,image/gif,image/webp");
    pickFiles(view(), [circle, { ...circle, name: "second.png" }]);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await window
      .getByRole("button", { name: text("session.attached.remove", { name: "second.png" }) })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    expect(
      all(`[aria-label="${text("session.attached")}"] img`).map((image) =>
        image.getAttribute("alt"),
      ),
    ).toEqual([circle.name]);
    expect(host.access).not.toBe("");
    expect(all(`img[src*="${host.access}"]`)).toEqual([]);
  });

  it("does not attach a file that is no image, and says why above the message box", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });

    pickFiles(view(), [
      { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
    ]);

    await expect
      .element(
        window.getByText(
          text("session.image.notAttached", {
            name: "notes.png",
            reason: text("session.image.typeNotTaken"),
          }),
        ),
      )
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("holds Send while an image is on its way to the Host, and lets it go once it is stored", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const files = await imageFilesOf(imageDescribed);
    const letGo = holdStoring(view(), "wait");

    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), files);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);
    await expect.element(sendButtonIn(window)).toBeDisabled();
    letGo();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("stores the images of a second pick made while the first is on its way, and both", async () => {
    const { view } = await sessionInWindow({ recording: imageDescribed });
    const [circle] = await imageFilesOf(imageDescribed);
    if (circle === undefined) {
      throw new Error("The recording holds no image.");
    }
    const letGo = holdStoring(view(), "wait");

    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading"]);
    pickFiles(view(), [{ ...circle, name: "second.png" }]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Uploading", "Uploading"]);
    letGo();

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
  });

  it("holds Send while an image failed to reach the Host, shows why, and lets it go once that image is removed", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const files = await imageFilesOf(imageDescribed);
    holdStoring(view(), "fail");

    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), files);

    await expect.poll(() => thumbnailsIn(view())).toEqual(["Failed"]);
    await expect
      .element(
        window.getByRole("alert").getByText(
          text("session.attached.failed", {
            name: files[0]?.name ?? "",
            reason: text("session.image.unreachable"),
          }),
        ),
      )
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(sendButtonIn(window)).toBeDisabled();
    await window
      .getByRole("button", {
        name: text("session.attached.remove", { name: files[0]?.name ?? "" }),
      })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
  });

  it("sends the message with its image, shows the image above the bubble, also after a reload, and the Harness's answer", async () => {
    const { all, playUntil, reload, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const files = await imageFilesOf(imageDescribed);
    pickFiles(view(), files);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendIn(window, await commands.recordedMessage(imageDescribed));

    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const message = userMessagesIn(saved)[0];
    const images = message?.content._tag === "UserMessage" ? message.content.images : [];
    expect(images.map(({ type }) => type)).toEqual(["image/png"]);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    expect(messageImagesIn(view())[0]?.getAttribute("src")).toMatch(/^blob:/u);
    expect(all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(1);
    await expect
      .element(regionIn(window).getByText("A solid red circle on a plain white background."))
      .toBeVisible();

    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(1);
  });

  it("sends a message of an image alone, which has no bubble, also after a reload", async () => {
    const { all, playUntil, reload, view, window } = await sessionInWindow({
      recording: imageAlone,
    });
    pickFiles(view(), await imageFilesOf(imageAlone));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendButtonIn(window).click();

    await playUntil(turnEnded);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toEqual([]);
    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toEqual([]);
  });

  it("shows no + where the Harness takes no images", async () => {
    const { window } = await sessionInWindow({ withoutCapabilities: true });

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => attachButtonIn(window).query()).toBeNull();
  });
});

const pasteInto = (view: Window | null, data: DataTransfer) => {
  const box = view?.document.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${text("session.messageBox")}"]`,
  );
  if (box === null || box === undefined || view === null) {
    throw new Error("The page has no message box.");
  }
  const paste = new ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
  });
  box.dispatchEvent(paste);
  return paste.defaultPrevented;
};

const dropOnto = (view: Window | null, target: Element | null | undefined, data: DataTransfer) => {
  if (view === null || target === null || target === undefined) {
    throw new Error("The page has no such place to drop onto.");
  }
  const over = new DragEvent("dragover", {
    dataTransfer: data,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(over);
  const drop = new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true });
  target.dispatchEvent(drop);
  return { allowed: over.defaultPrevented, taken: drop.defaultPrevented };
};

const pngFileOfSize = (name: string, size: number): ImageFile => ({
  name,
  type: "image/png",
  bytes: pngOfSize(size),
});

const notAttachedText = (
  name: string,
  reason:
    | "session.image.typeNotTaken"
    | "session.image.tooLarge"
    | "session.image.tooMany"
    | "session.image.tooLargeTogether"
    | "session.image.imagesNotTaken",
) => text("session.image.notAttached", { name, reason: text(reason) });

describe("images by paste and by drop", () => {
  it("attaches an image pasted into the message box in place of the paste, and leaves the text of a paste to the page, which pastes it as before, also beside an image", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();

    const textTaken = pasteInto(view(), dataCarrying([], "Just words."));
    const imageTaken = pasteInto(view(), dataCarrying([circle]));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    const bothTaken = pasteInto(
      view(),
      dataCarrying([{ ...circle, name: "beside.png" }], "Words beside it."),
    );

    expect(textTaken).toBe(false);
    expect(imageTaken).toBe(true);
    expect(bothTaken).toBe(false);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("");
  });

  it("attaches the images among files copied in the Finder, refuses the file that is none, and types no file's name", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();
    await messageBoxIn(window).fill("Look at these.");

    const taken = pasteInto(
      view(),
      dataCarrying([
        circle,
        { name: "notes.txt", type: "text/plain", bytes: new TextEncoder().encode("Just words.") },
        { ...circle, name: "cafe\u0301.png" },
      ]),
    );

    expect(taken).toBe(true);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect
      .element(window.getByText(notAttachedText("notes.txt", "session.image.typeNotTaken")))
      .toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Look at these.");
  });

  it("says why a dropped file is not attached above the request card that stands in the message box's place", async () => {
    const { playUntil, view, window } = await sessionInWindow({ recording: permissionAllowed });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await playUntil(requestWaiting);
    await expect.element(requestCardIn(window)).toBeVisible();

    const dropped = dropOnto(
      view(),
      view()?.document.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([
        { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
      ]),
    );

    expect(dropped.taken).toBe(true);
    await expect
      .element(window.getByText(notAttachedText("notes.png", "session.image.typeNotTaken")))
      .toBeVisible();
    await expect.element(requestCardIn(window)).toBeVisible();
  });

  it("attaches image files dropped onto the main area, onto the Session's items and onto the message box, and the page opens none of them in its place", async () => {
    const { view } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();
    const doc = view()?.document;

    const onItems = dropOnto(
      view(),
      doc?.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([circle]),
    );
    const onBox = dropOnto(
      view(),
      doc?.querySelector(`textarea[aria-label="${text("session.messageBox")}"]`),
      dataCarrying([{ ...circle, name: "second.png" }]),
    );
    const ofText = dropOnto(
      view(),
      doc?.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([], "Just words."),
    );

    expect(onItems).toEqual({ allowed: true, taken: true });
    expect(onBox).toEqual({ allowed: true, taken: true });
    expect(ofText).toEqual({ allowed: false, taken: false });
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
  });

  it("refuses a pasted and a dropped image where the Harness takes no images, with why above the message box", async () => {
    const { view, window } = await sessionInWindow({ withoutCapabilities: true });
    const circle = await theCircle();

    pasteInto(view(), dataCarrying([circle]));
    await expect
      .element(window.getByText(notAttachedText(circle.name, "session.image.imagesNotTaken")))
      .toBeVisible();
    const dropped = dropOnto(
      view(),
      view()?.document.querySelector(`[aria-label="${text("session.items")}"]`),
      dataCarrying([{ ...circle, name: "dropped.png" }]),
    );

    expect(dropped.taken).toBe(true);
    await expect
      .element(window.getByText(notAttachedText("dropped.png", "session.image.imagesNotTaken")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });
});

describe("the refusals of a file, above the message box", () => {
  it("refuses a file of a wrong type and one past 10 MiB, each with its reason, and attaches neither", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });

    pickFiles(view(), [
      { name: "notes.png", type: "image/png", bytes: new TextEncoder().encode("Just words.") },
      pngFileOfSize("huge.png", 10 * 1024 * 1024 + 1),
    ]);

    await expect
      .element(window.getByText(notAttachedText("notes.png", "session.image.typeNotTaken")))
      .toBeVisible();
    await expect
      .element(window.getByText(notAttachedText("huge.png", "session.image.tooLarge")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("refuses a 21st image, and images past 80 MiB together, each with its reason, and attaches neither", async () => {
    const { view, window } = await sessionInWindow({ recording: imageDescribed });
    const circle = await theCircle();
    holdStoring(view(), "wait");

    pickFiles(
      view(),
      Array.from({ length: 20 }, (_, place) => ({ ...circle, name: `picture-${place + 1}.png` })),
    );
    await expect.poll(() => thumbnailsIn(view()).length).toBe(20);
    pasteInto(view(), dataCarrying([{ ...circle, name: "picture-21.png" }]));

    await expect
      .element(window.getByText(notAttachedText("picture-21.png", "session.image.tooMany")))
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(view())).toHaveLength(20);

    const { view: second, window: secondWindow } = await sessionInWindow({
      recording: imageDescribed,
    });
    holdStoring(second(), "wait");
    pickFiles(
      second(),
      Array.from({ length: 8 }, (_, place) =>
        pngFileOfSize(`large-${place + 1}.png`, 10 * 1024 * 1024),
      ),
    );
    await expect.poll(() => thumbnailsIn(second()).length).toBe(8);
    pickFiles(second(), [circle]);

    await expect
      .element(
        secondWindow.getByText(notAttachedText(circle.name, "session.image.tooLargeTogether")),
      )
      .toBeVisible();
    await expect.poll(() => thumbnailsIn(second())).toHaveLength(8);
  });
});

describe("attached images and the Session", () => {
  it("keeps the attached images with the Session across a switch to another Session and back", async () => {
    const { address, host, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    const attachedIn = sessionId();
    await startSessions(host, [site]);
    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(attachedIn);
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await rowOfProject(window, "app").click();

    await expect.poll(() => sessionIdIn(address())).toBe(attachedIn);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(window.getByRole("img", { name: circle.name })).toBeVisible();
  });

  it("sends an image into a running Turn as text goes in, shows it with its message, and the Model's answer to it", async () => {
    const { all, playUntil, view, window } = await sessionInWindow({ recording: imageIntoTurn });
    const [first = "", second = ""] = await commands.recordedMessages(imageIntoTurn);
    await sendIn(window, first);
    await playUntil(toolRunning);
    await expect.element(window.getByRole("button", { name: text("session.stop") })).toBeVisible();

    pickFiles(view(), await imageFilesOf(imageIntoTurn));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await sendIn(window, second);

    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const messages = userMessagesIn(saved);
    expect(saved.turns).toHaveLength(1);
    expect(
      messages.map((item) =>
        item.content._tag === "UserMessage"
          ? [item.turnId, item.content.images.map(({ type }) => type)]
          : undefined,
      ),
    ).toEqual([
      [saved.turns[0]?.id, []],
      [saved.turns[0]?.id, ["image/png"]],
    ]);
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.poll(() => all("[data-kind=UserMessage] [data-slot=bubble]")).toHaveLength(2);
    await expect
      .element(regionIn(window).getByText(/A solid red circle on a white background\./u))
      .toBeVisible();
  });
});

const refuseRecords = (view: Window | null) => {
  const page: (Window & typeof globalThis) | undefined =
    view === null ? undefined : Object.assign(view);
  if (page !== undefined) {
    page.IDBObjectStore.prototype.put = () => {
      throw new DOMException("The disk is full.", "QuotaExceededError");
    };
  }
};

const hidePage = (view: Window | null) => {
  if (view !== null) {
    Object.defineProperty(view.document, "visibilityState", { get: () => "hidden" });
    view.document.dispatchEvent(new Event("visibilitychange"));
  }
};

const filesInPicker = (view: Window | null) =>
  view?.document.querySelector<HTMLInputElement>("input[type=file]")?.files?.length;

const countReadsAndUploads = (view: Window | null) => {
  const slices = vi.spyOn(Blob.prototype, "slice");
  const requests = view === null ? undefined : vi.spyOn(view, "fetch");
  return () => ({
    reads: slices.mock.calls.length,
    uploads: requests?.mock.calls.filter(([, init]) => init?.method === "POST").length,
  });
};

describe("unsent text and attached images after a reload", () => {
  it("are in the message box again, each of two Sessions with its own, and the record holds an image's id and none of its bytes", async () => {
    const { all, inApp, inSite, reload, view, window } = await twoSessionsInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await messageBoxIn(window).fill("What I keep for app");
    pickFiles(view(), [circle]);
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.poll(() => imagesKeptOf(inApp)).toHaveLength(1);
    await expect.poll(() => draftsKeptOf(inSite)).toHaveLength(1);

    await reload();

    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
    await expect
      .poll(() => all(`img[alt="${circle.name}"]`).map((picture) => picture.getAttribute("src")))
      .toEqual([expect.stringMatching(/^blob:/u)]);
    await expect.element(sendButtonIn(window)).toBeEnabled();
    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("an image attached before the reload is sent with the message, and neither is in the message box after another", async () => {
    const { playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    await messageBoxIn(window).fill(await commands.recordedMessage(imageDescribed));
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    await reload();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);

    await sendButtonIn(window).click();

    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
    const saved = await playUntil(turnEnded);
    const [message] = userMessagesIn(saved);
    expect(message?.content._tag === "UserMessage" ? message.content.images : []).toHaveLength(1);
    await reload();
    await expect.poll(() => messageImagesIn(view()).length).toBe(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
  });

  it("typing or attaching while the database is still read keeps the other half of what was kept", async () => {
    const { reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    await messageBoxIn(window).fill("Kept before");
    pickFiles(view(), [circle]);
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [image = ""] = await imagesKeptOf(sessionId());

    const letTyped = await holdDatabase();
    await reload();
    await messageBoxIn(window).fill("Typed meanwhile");
    await letTyped();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("Typed meanwhile");
    await expect
      .poll(() => draftKeptOf(sessionId()))
      .toEqual({ text: "Typed meanwhile", images: [[circle.name, image]] });

    const letAttached = await holdDatabase();
    await reload();
    await expect.element(attachButtonIn(window)).toBeVisible();
    const readsAndUploads = countReadsAndUploads(view());
    pickFiles(view(), [{ ...circle, name: "attached-meanwhile.png" }]);
    await expect.poll(() => filesInPicker(view())).toBe(0);
    await messageBoxIn(window).fill("Typed after the pick");
    await expect.element(messageBoxIn(window)).toHaveValue("Typed after the pick");
    expect(readsAndUploads()).toEqual({ reads: 0, uploads: 0 });
    expect(thumbnailsIn(view())).toEqual([]);
    await letAttached();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored", "Stored"]);
    await expect.element(messageBoxIn(window)).toHaveValue("Typed after the pick");
    expect(readsAndUploads()).toEqual({ reads: 1, uploads: 1 });
    await expect
      .poll(() => draftKeptOf(sessionId()))
      .toEqual({
        text: "Typed after the pick",
        images: [
          [circle.name, image],
          ["attached-meanwhile.png", expect.any(String)],
        ],
      });
  });

  it("a message sent while the database is still read waits, and goes with the image kept", async () => {
    const { all, playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const message = await commands.recordedMessage(imageDescribed);
    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [image = ""] = await imagesKeptOf(sessionId());
    const letRead = await holdDatabase();
    await reload();

    await sendIn(window, message);

    await expect.element(sendButtonIn(window)).toBeDisabled();
    await expect.element(messageBoxIn(window)).toHaveValue(message);
    expect(all("[data-kind=UserMessage]")).toEqual([]);
    await letRead();
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await sendButtonIn(window).click();
    const messages = userMessagesIn(await playUntil(turnEnded));
    expect(
      messages.map(({ content }) =>
        content._tag === "UserMessage" ? [content.text, content.images.map(({ id }) => id)] : [],
      ),
    ).toEqual([[message, [image]]]);
  });

  it.each([
    { how: "unloads", leave: () => {} },
    { how: "is hidden", leave: hidePage },
  ])("text typed just before the page $how comes from the journal", async ({ leave }) => {
    const { reload, sessionId, view, window } = await sessionInWindow();
    refuseRecords(view());
    await messageBoxIn(window).fill("The last words");
    leave(view());
    if (leave === hidePage) {
      expect(localStorage.getItem("dm-bench/unsent-journal")).toContain("The last words");
    }

    await reload();

    await expect.element(messageBoxIn(window)).toHaveValue("The last words");
    await expect.poll(() => draftsKeptOf(sessionId())).toHaveLength(1);
    await expect.poll(() => localStorage.getItem("dm-bench/unsent-journal")).toBeNull();
  });

  it("text handed back after a refusal is there again, and is in the journal at once", async () => {
    const { reload, view, window } = await sessionInWindow({ recording: null });
    refuseRecords(view());

    await sendIn(window, "Hello");

    await expect.element(window.getByRole("alert")).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
    expect(localStorage.getItem("dm-bench/unsent-journal")).toContain("Hello");
    await reload();
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");
  });

  it("nothing is left of a Session that another Client deletes", async () => {
    const { host, inApp, inSite, window } = await twoSessionsInWindow();
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await messageBoxIn(window).fill("What I keep for app");
    await expect.poll(() => draftsKeptOf(inApp)).toHaveLength(1);
    await expect.poll(() => draftsKeptOf(inSite)).toHaveLength(1);

    await askHost(host, (client) => client.DeleteSession({ sessionId: inSite }));

    await expect.poll(() => draftsKeptOf(inSite)).toEqual([]);
    await expect.poll(() => draftsKeptOf(inApp)).toHaveLength(1);
  });

  it("nothing is kept while the browser storage can be neither read nor written, and typing, attaching and sending work", async () => {
    shell.storageBreaks = true;
    const { playUntil, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    await messageBoxIn(window).fill("Kept in memory alone");
    await reload();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.element(messageBoxIn(window)).toHaveValue("");

    pickFiles(view(), await imageFilesOf(imageDescribed));
    await expect.poll(() => thumbnailsIn(view())).toEqual(["Stored"]);
    await sendIn(window, await commands.recordedMessage(imageDescribed));

    const saved = await playUntil(turnEnded);
    expect(userMessagesIn(saved)).toHaveLength(1);
    await expect.element(messageBoxIn(window)).toHaveValue("");
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });

  it("an attached image that the Host no longer has says so in its place, and is removed with its control", async () => {
    const { host, reload, sessionId, view, window } = await sessionInWindow({
      recording: imageDescribed,
    });
    const circle = await theCircle();
    pickFiles(view(), [circle]);
    await expect.poll(() => imagesKeptOf(sessionId())).toHaveLength(1);
    const [id = ""] = await imagesKeptOf(sessionId());
    await commands.removeStoredImage(host.dataFolder, id);

    await reload();

    const missing = window.getByRole("img", {
      name: text("session.message.imageNotShown", { reason: text("session.image.notFound") }),
    });
    await expect.element(missing).toBeVisible();
    await window
      .getByRole("button", { name: text("session.attached.remove", { name: circle.name }) })
      .click();
    await expect.poll(() => thumbnailsIn(view())).toEqual([]);
    await expect.poll(() => draftsKeptOf(sessionId())).toEqual([]);
  });
});
