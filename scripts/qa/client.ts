import type { HostClient } from "@dm-bench/core/client";
import { stdout } from "node:process";

import { runCommand } from "./command.ts";
import { askHostOf } from "./host-client.ts";
import type { Asking } from "./host-client.ts";
import { openRunFolder } from "./run-folder.ts";
import { readSnippet } from "./snippet.ts";
import { attachToWindow } from "./window.ts";

type ClientSnippet = (
  client: HostClient,
  args: ReadonlyArray<string>,
) => ReturnType<Asking<unknown>>;

const isClientSnippet = (value: unknown): value is ClientSnippet => typeof value === "function";

const usage = `client.ts <run folder> <snippet.ts> [<argument>...]
Asks the Host as a second Client: the snippet's default export is given the connected client and the
arguments and returns an Effect, whose result is printed as JSON.`;

await runCommand(usage, async ([folder, file, ...args]) => {
  if (folder === undefined || file === undefined) {
    return undefined;
  }
  const snippet = await readSnippet(file, isClientSnippet);
  const { browser, page } = await attachToWindow(openRunFolder(folder));
  try {
    const result = await askHostOf(page, (client) => snippet(client, args));
    stdout.write(`${JSON.stringify(result, null, 2) ?? "undefined"}\n`);
    return 0;
  } finally {
    await browser.close();
  }
});
