import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { startSessions } from "../test-support/asking-the-host.ts";
import { settingsTold } from "../test-support/declarations.ts";
import { showHostLogOnFailure } from "../test-support/host-log.ts";
import { stoppedTurn, subagent } from "../test-support/recordings.ts";
import { app } from "../test-support/window-page.ts";

const printed: Array<string> = [];
vi.spyOn(console, "error").mockImplementation((words: string) => {
  printed.push(words);
});

afterEach(async (test) => {
  showHostLogOnFailure(test);
  await commands.endHosts();
});

const lineOf = (recording: string) => `The recording ${recording} holds no start-up answer.`;

const hostThatLogs = async (recording: string) => {
  const host = await commands.startHost({ recording });
  for (const { id } of await startSessions(host, [app])) {
    await settingsTold(host, id);
  }
  await expect.poll(() => commands.hostLog()).toContain(lineOf(recording));
};

// Each test but the first looks at what Vitest's hooks left of the one before it.
describe("what a test's Hosts logged", () => {
  it.fails("is kept over the end of its Hosts within the test", async () => {
    await hostThatLogs(stoppedTurn);
    await commands.endHosts();
    await hostThatLogs(subagent);
    await commands.endHosts();
    expect.fail("This test fails, so that the next one finds its Hosts' log printed.");
  });

  it("is printed once the test failed", async () => {
    const words = printed.splice(0);
    expect(words).toHaveLength(1);
    expect(words[0]).toContain(lineOf(stoppedTurn));
    expect(words[0]).toContain(lineOf(subagent));

    await hostThatLogs(stoppedTurn);
  });

  it("is not printed where the test passed, and is gone for the next one", async () => {
    expect(printed).toEqual([]);
    expect(await commands.hostLog()).toBe("");
  });
});
