// Keeps an agent from rewriting a file by a Python script that never checks that its old text was there.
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
