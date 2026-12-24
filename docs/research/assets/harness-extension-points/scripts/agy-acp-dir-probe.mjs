// ACP session/new with an extra directory holding .agents/ and AGENTS.md, plus appended system prompt.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync, rmSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/agy-acp-dir.jsonl`;
writeFileSync(out, ""); rmSync(`${R}/out/agy-mcp-acpdir.jsonl`, { force: true }); rmSync(`${R}/out/hook-agy-acpdir.json`, { force: true });
const log = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + "\n");
const agent = spawn("agy", ["acp"], { cwd: `${R}/project-plain`, env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }, stdio: ["pipe", "pipe", "ignore"] });
const pending = new Map(); let id = 1;
const send = (msg) => { log("client->agent", msg); agent.stdin.write(JSON.stringify(msg) + "\n"); };
const request = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); send({ jsonrpc: "2.0", id: i, method, params }); setTimeout(() => res({ error: "probe timeout" }), 120000); });
createInterface({ input: agent.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  log("agent->client", m);
  if (m.method && m.id !== undefined) {
    if (m.method === "session/request_permission") return send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow" } } });
    return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not handled by probe" } });
  }
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); }
});
await request("initialize", { protocolVersion: 1, clientInfo: { name: "dmbench-probe", version: "0.0.0" }, clientCapabilities: {} });
const s = await request("session/new", { cwd: `${R}/project-plain`, additionalDirectories: [`${R}/agy/bundle-acp`], mcpServers: [], _meta: { antigravity: { systemPrompt: { append: "The system prompt codeword is CERULEAN." } } } });
const sessionId = s.result?.sessionId;
if (sessionId) {
  await request("session/set_config_option", { sessionId, configId: "model", value: "gemini-helium" });
  await request("session/set_config_option", { sessionId, configId: "thought_level", value: "low" });
  await request("session/prompt", { sessionId, prompt: [{ type: "text", text: "If you have an MCP tool dmbench_ping, call it. If you have a skill dmbench-acpdir-skill, read it to get the probe word. Reply on one line: ping=<result>, word=<probe word>, rules=<bundle instruction codeword>, system=<system prompt codeword>. Write NONE for anything you do not have. Do not search the file system." }] });
}
agent.stdin.end(); await new Promise((r) => setTimeout(r, 1500)); agent.kill(); console.log("PROBE-DONE"); process.exit(0);
