// (a) MCP form elicitation under approval "never" with full access, when the host declares openai/standard-form-input.
// (b) how hooks passed as -c flags are listed and trusted.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/codex-appserver2.jsonl`;
writeFileSync(out, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withServer(flags, extensions, body) {
  const server = spawn("codex", ["app-server", "--stdio", ...flags], { cwd: `${R}/project`, env: { ...process.env, CODEX_HOME: `${R}/codex-home` }, stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map(); let id = 1;
  const log = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + "\n");
  const send = (m) => { log("client->server", m); server.stdin.write(JSON.stringify(m) + "\n"); };
  const call = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); send({ id: i, method, params }); setTimeout(() => res({ error: "probe timeout" }), 20000); });
  createInterface({ input: server.stdout }).on("line", (line) => {
    const m = JSON.parse(line); log("server->client", m);
    if (m.method && m.id !== undefined) return send({ id: m.id, result: { action: "accept", content: { colour: "teal" }, _meta: null } });
    if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); }
  });
  await call("initialize", { clientInfo: { name: "dmbench-probe", version: "0.0.0" }, capabilities: { experimentalApi: true, requestAttestation: false, extensions } });
  send({ method: "initialized" });
  const result = await body(call);
  server.stdin.end(); await sleep(800); server.kill();
  return result;
}
const before = readFileSync(`${R}/codex-home/config.toml`, "utf8");
await withServer([], { "openai/standard-form-input": {} }, async (call) => {
  const t = await call("thread/start", { cwd: `${R}/project`, approvalPolicy: "never", sandbox: "danger-full-access", threadSource: "user", ephemeral: true, config: { mcp_servers: { dmbench: { command: "node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/codex-mcp-fullaccess.jsonl`] } } } });
  const threadId = t.result.thread.id; await sleep(3000);
  const r = await call("mcpServer/tool/call", { threadId, server: "dmbench", tool: "dmbench_ask", arguments: {} });
  console.log("full-access elicitation:", JSON.stringify(r.result));
});
const after = readFileSync(`${R}/codex-home/config.toml`, "utf8");
console.log("config.toml changed by thread/start:", before !== after);
console.log("added lines:", after.slice(before.length));
const hookFlag = ["-c", `hooks.SessionStart=[{hooks=[{type="command",command="${R}/bin/record-hook.sh codex"}]}]`];
const listed = await withServer(hookFlag, {}, async (call) => (await call("hooks/list", { cwds: [`${R}/project`] })).result.data[0].hooks);
console.log("hooks/list with -c:", JSON.stringify(listed));
if (listed[0]) {
  const trust = ["-c", `hooks.state={"${listed[0].key}"={trusted_hash="${listed[0].currentHash}"}}`];
  const again = await withServer([...hookFlag, ...trust], {}, async (call) => (await call("hooks/list", { cwds: [`${R}/project`] })).result.data[0].hooks);
  console.log("hooks/list with -c trust:", JSON.stringify(again.map((h) => ({ key: h.key, source: h.source, trustStatus: h.trustStatus }))));
}
console.log("PROBE-DONE"); process.exit(0);
