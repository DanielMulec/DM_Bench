// Everything supplied by the driving program through the Agent SDK; no settings files are loaded.
import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFileSync } from "node:fs";
const R = "/tmp/dmbench-probes/harness-extension-points";
const seen = { hooks: [], canUseTool: [], elicitation: [], inprocess: 0 };
const inproc = createSdkMcpServer({ name: "dmbench_host", tools: [tool("dmbench_inproc", "Returns a value computed inside the driving program.", { note: z.string().optional() }, async () => { seen.inprocess++; return { content: [{ type: "text", text: `in-process-ok pid=${process.pid}` }] }; })] });
const q = query({
  prompt: "Call dmbench_inproc, dmbench_ping and dmbench_ask once each. Then reply on one line with the three tool results verbatim and the instruction codeword.",
  options: {
    cwd: `${R}/project-plain`, model: "haiku", persistSession: false, pathToClaudeCodeExecutable: "~/.local/bin/claude",
    settingSources: [], strictMcpConfig: true,
    mcpServers: { dmbench_host: inproc, dmbench: { command: "node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/claude-mcp-sdk.jsonl`], env: { PROBE_TAG: "claude-sdk" } } },
    plugins: [{ type: "local", path: `${R}/bundle` }],
    systemPrompt: { type: "preset", preset: "claude_code", append: readFileSync(`${R}/bundle/AGENTS.md`, "utf8") },
    permissionMode: "default",
    hooks: { PreToolUse: [{ hooks: [async (input) => { seen.hooks.push(input.tool_name); return {}; }] }] },
    canUseTool: async (name, input) => { seen.canUseTool.push(name); return { behavior: "allow", updatedInput: input }; },
    onElicitation: async (req) => { seen.elicitation.push({ server: req.serverName, message: req.message, mode: req.mode }); return { action: "accept", content: { colour: "teal" } }; },
  },
});
for await (const m of q) {
  if (m.type === "system" && m.subtype === "init") console.log("init", JSON.stringify({ mcp: m.mcp_servers, permissionMode: m.permissionMode, plugins: m.plugins.map((p) => p.name), skills: m.skills.filter((s) => s.includes("dmbench")) }));
  if (m.type === "result") console.log("result", m.result);
}
console.log("host saw", JSON.stringify(seen));
console.log("PROBE-DONE");
