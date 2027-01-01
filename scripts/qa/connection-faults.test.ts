/** The faults in real Chromium, on a page whose WebSockets reach a stand-in for the Host. */
import { chromium } from "playwright";
import type { Browser, Page, WebSocketRoute } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { faultsOn } from "./connection-faults.ts";
import type { ConnectionFaults } from "./connection-faults.ts";

const connection = "ws://127.0.0.1:9/connection";

/** Has a socket in the page as `socket`, and what it was told as `told`. */
const connecting = `new Promise((settle) => {
  globalThis.told = [];
  globalThis.socket = new WebSocket("${connection}");
  socket.addEventListener("open", () => settle("open"));
  socket.addEventListener("message", ({ data }) => told.push(...JSON.parse(data).map((each) => each.requestId)));
  socket.addEventListener("close", ({ code }) => { told.push("closed"); settle("closed"); });
})`;

const request = (id: string, tag: string) => ({ _tag: "Request", id, tag, payload: {} });
const reply = (requestId: string) => ({ _tag: "Exit", requestId });

let browser: Browser | undefined;
let page: Page;
let faults: ConnectionFaults;
let host: WebSocketRoute | undefined;
let heard: Array<unknown> = [];

const told = () => page.evaluate<unknown>("globalThis.told");
/** Has the page send the messages, and waits until the stand-in has them. */
const sends = async (...messages: ReadonlyArray<object>) => {
  const before = heard.length;
  await page.evaluate(`socket.send(${JSON.stringify(JSON.stringify(messages))})`);
  await expect.poll(() => heard.slice(before)).toEqual([messages]);
};
const answers = (...ids: ReadonlyArray<string>) => host?.send(JSON.stringify(ids.map(reply)));

beforeAll(async () => {
  browser = await chromium.launch();
}, 30_000);

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  if (browser === undefined) {
    throw new Error("The browser did not start.");
  }
  heard = [];
  page = await browser.newPage();
  await page.route("http://qa.test/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>A page</p>" }),
  );
  await page.routeWebSocket(connection, (route) => {
    host = route;
    route.onMessage((data) => {
      heard.push(JSON.parse(data.toString()));
    });
  });
  await page.goto("http://qa.test/");
  faults = await faultsOn(page);
  expect(await page.evaluate(connecting)).toBe("open");
});

afterEach(async () => {
  await page.close();
});

describe("the faults of the Window's connection", () => {
  it("let every message through while none is asked for", async () => {
    await sends(request("1", "OpenList"));

    answers("1", "2");

    await expect.poll(told).toEqual(["1", "2"]);
  });

  it("hold the replies to requests of that name alone, and hand them over in order", async () => {
    await faults.hold("SendMessage");
    await sends(request("1", "SendMessage"), request("2", "OpenList"));

    answers("1", "2");
    answers("1", "3");
    await expect.poll(told).toEqual(["2", "3"]);
    const released = await faults.release();
    answers("1");

    expect(released).toBe(2);
    await expect.poll(told).toEqual(["2", "3", "1", "1", "1"]);
  });

  it("hold on after the page is loaded again, until released", async () => {
    await faults.hold("OpenList");
    await page.reload();
    await page.evaluate(connecting);
    await sends(request("1", "OpenList"));

    answers("1", "2");
    await expect.poll(told).toEqual(["2"]);

    expect(await faults.release()).toBe(1);
    await expect.poll(told).toEqual(["2", "1"]);
  });

  it("drop the open connection, and never hand over what was held on it", async () => {
    await faults.hold("SendMessage");
    await sends(request("1", "SendMessage"));
    answers("1", "2");
    await expect.poll(told).toEqual(["2"]);

    const dropped = [await faults.drop(), await faults.drop()];
    await faults.release();

    expect(dropped).toEqual([1, 0]);
    await expect.poll(told).toEqual(["2", "closed"]);
  });

  it("refuse a new connection until that is over", async () => {
    await faults.refuse(true);
    const refused = await page.evaluate(connecting);
    await faults.refuse(false);
    const taken = await page.evaluate(connecting);

    expect([refused, taken]).toEqual(["closed", "open"]);
  });

  it("drop the connection once the next request of that name went out, unanswered", async () => {
    await faults.dropAfter("SendMessage");
    await sends(request("1", "OpenList"));
    await sends(request("2", "SendMessage"));
    await expect.poll(told).toEqual(["closed"]);
    await page.evaluate(connecting);
    await sends(request("1", "SendMessage"));
    answers("1");

    await expect.poll(told).toEqual(["1"]);
    expect(heard).toEqual([
      [request("1", "OpenList")],
      [request("2", "SendMessage")],
      [request("1", "SendMessage")],
    ]);
  });

  it("hold and release once where two snippets asked for them before the page is loaded again", async () => {
    const again = await faultsOn(page);
    await again.hold("OpenList");
    await page.reload();
    await page.evaluate(connecting);
    await sends(request("1", "OpenList"));
    answers("1", "2");
    await expect.poll(told).toEqual(["2"]);

    expect(await again.release()).toBe(1);
    await expect.poll(told).toEqual(["2", "1"]);
  });

  it("stay as they are for the next snippet, whose page is not loaded again", async () => {
    await faults.hold("OpenList");
    await sends(request("1", "OpenList"));
    answers("1", "2");
    await expect.poll(told).toEqual(["2"]);

    const again = await faultsOn(page);

    expect(await again.release()).toBe(1);
    await expect.poll(told).toEqual(["2", "1"]);
  });
});
