import { connectToHost } from "@dm-bench/core/client";
import { Effect, Redacted } from "effect";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { hostCommands } from "./hosts.ts";
import type { RunningHost } from "./hosts.ts";

const page = { sessionId: "the page under test" };
const otherPage = { sessionId: "another page" };

afterEach(async () => {
  for (const each of [page, otherPage]) {
    await hostCommands.endHosts(each);
    hostCommands.forgetHostLog(each);
  }
});

const idOf = ({ access, url }: RunningHost) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(connectToHost({ url, access: Redacted.make(access) }), (client) =>
        Effect.map(client.DescribeHost(), ({ id }) => id),
      ),
    ),
  );

describe("the end of a page's Hosts", () => {
  it("stops one still starting before its Data Folder goes, and leaves another page's alone", async () => {
    const before = await hostCommands.startHost(page);
    await hostCommands.stopHost(page, before.url);
    const other = await hostCommands.startHost(otherPage);
    const otherId = await idOf(other);

    const starting = hostCommands.startHost(page, { dataFolder: before.dataFolder });
    const [started] = await Promise.allSettled([starting, hostCommands.endHosts(page)]);

    expect(started.status).toBe("rejected");
    expect(existsSync(before.dataFolder)).toBe(false);
    expect(existsSync(other.dataFolder)).toBe(true);
    expect(await idOf(other)).toBe(otherId);
  });
});

describe("a Data Folder", () => {
  it("is refused to a page that did not make it, and stays its maker's", async () => {
    const other = await hostCommands.startHost(otherPage);
    await hostCommands.stopHost(otherPage, other.url);
    const { dataFolder } = other;

    await expect(hostCommands.startHost(page, { dataFolder })).rejects.toThrow(/no throwaway/u);
    await expect(hostCommands.copyDataFolder(page, dataFolder)).rejects.toThrow(/no throwaway/u);
    await hostCommands.endHosts(page);

    expect(existsSync(dataFolder)).toBe(true);
  });
});
