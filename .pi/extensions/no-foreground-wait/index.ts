// Keeps the session Daniel talks to from running a command that waits.
// Applies in the terminal interface only: a background subagent may wait, nobody is locked out by it.
// Tool calls made from inside a codemode script pass through here too.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { verdict } from "./rules.ts";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event, ctx) => {
    if (ctx.mode !== "tui") return undefined;
    const input = event.input as Record<string, unknown>;
    const result = verdict(event.toolName.toLowerCase(), input);
    if (result.kind === "block") return { block: true, reason: result.reason };
    if (result.kind === "limit") input.timeout = result.timeout;
    return undefined;
  });
}
