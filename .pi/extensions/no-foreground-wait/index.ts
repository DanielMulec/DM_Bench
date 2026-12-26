// Keeps the session Daniel talks to from running a herdr command that waits on an agent in another pane.
// Applies in the terminal interface only. Tool calls made from inside a codemode script pass through here too.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { verdict } from "./rules.ts";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event, ctx) => {
    if (ctx.mode !== "tui") return undefined;
    const result = verdict(event.toolName.toLowerCase(), event.input as Record<string, unknown>);
    if (result.kind === "block") return { block: true, reason: result.reason };
    return undefined;
  });
}
