// ACP session/new with a client-supplied stdio MCP server, then one turn on the cheapest model.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/agy-acp.jsonl`;
writeFileSync(out, "");
const log = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + "\n");
const agent = spawn("agy", ["acp"], { cwd: `${R}/project-plain`, stdio: ["pipe", "pipe", "ignore"] });
const pending = new Map(); let id = 1;
const send = (msg) => { log("client->agent", msg); agent.stdin.write(JSON.stringify(msg) + "\n"); };
const request = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); send({ jsonrpc: "2.0", id: i, method, params }); setTimeout(() => res({ error: "probe timeout" }), 150000); });
createInterface({ input: agent.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  log("agent->client", m);
  if (m.method && m.id !== undefined) {
    if (m.method === "session/request_permission") {
      const o = m.params.options.find((x) => x.kind === "allow_once") ?? m.params.options[0];
      return send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: o.optionId } } });
    }
    if (m.method === "elicitation/create") return send({ jsonrpc: "2.0", id: m.id, result: { action: "accept", content: { colour: "teal" } } });
    return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not handled by probe" } });
  }
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); }
});
await request("initialize", { protocolVersion: 1, clientInfo: { name: "dmbench-probe", version: "0.0.0" }, clientCapabilities: { elicitation: { form: {} } } });
const s = await request("session/new", { cwd: `${R}/project-plain`, mcpServers: [{ name: "dmbench", command: "/opt/homebrew/bin/node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/agy-mcp-acp.jsonl`], env: [{ name: "PROBE_TAG", value: "agy-acp" }] }] });
const sessionId = s.result.sessionId;
await request("session/set_config_option", { sessionId, configId: "model", value: "gemini-helium" });
await request("session/set_config_option", { sessionId, configId: "thought_level", value: "low" });
await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Call the MCP tools dmbench_ping and dmbench_ask (server dmbench) once each. Reply on one line with both results verbatim. Do not search the file system for anything else." }] });
agent.stdin.end(); await new Promise((r) => setTimeout(r, 1500)); agent.kill(); console.log("PROBE-DONE"); process.exit(0);
