// Supplied with `pi -e`: an MCP server for this session, a tool that runs inside Pi, and a permission gate.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { appendFileSync } from "node:fs";
const R = "/tmp/dmbench-probes/harness-extension-points";
export default function (pi: ExtensionAPI) {
  pi.registerMcpServer("dmbench", { command: "node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/pi-mcp.jsonl`], env: { PROBE_TAG: "pi" }, exposure: "direct" });
  pi.registerTool({ name: "dmbench_inproc", label: "In-process", description: "Returns a value computed inside the extension.", parameters: Type.Object({}),
    async execute() { return { content: [{ type: "text", text: "in-process-ok" }], details: {} }; } });
  pi.on("tool_call", async (event, ctx) => {
    appendFileSync(`${R}/out/pi-hook.log`, `tool_call ${event.toolName}\n`);
    if (event.toolName.includes("dmbench")) {
      const ok = await ctx.ui.confirm("DM Bench probe", `Allow ${event.toolName}?`);
      if (!ok) return { block: true, reason: "Blocked by probe" };
    }
  });
}
