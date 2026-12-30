// Keeps an agent from running a Git command that skips the repo's hooks.
// Tool calls made from inside a codemode script pass through here too.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { verdict } from "./rules.ts";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event) => {
    const result = verdict(event.toolName.toLowerCase(), event.input as Record<string, unknown>);
    if (result.kind === "block") return { block: true, reason: result.reason };
    return undefined;
  });
}
