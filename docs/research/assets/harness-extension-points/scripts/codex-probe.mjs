// Drives `codex app-server` over stdio. No model turn is started, so it costs nothing.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/codex-appserver.jsonl`;
writeFileSync(out, "");
const log = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + "\n");
const server = spawn("codex", ["app-server", "--stdio"], { cwd: `${R}/project`, env: { ...process.env, CODEX_HOME: `${R}/codex-home` }, stdio: ["pipe", "pipe", "pipe"] });
server.stderr.on("data", (d) => appendFileSync(`${R}/out/codex-appserver.stderr`, d));
const pending = new Map(); let id = 1;
const send = (m) => { log("client->server", m); server.stdin.write(JSON.stringify(m) + "\n"); };
const call = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); send({ id: i, method, params }); setTimeout(() => res({ error: "probe timeout" }), 30000); });
createInterface({ input: server.stdout }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return log("server->client", { nonJson: line }); }
  log("server->client", m);
  if (m.method && m.id !== undefined) {
    if (m.method === "mcpServer/elicitation/request") return send({ id: m.id, result: { action: "accept", content: { colour: "teal" }, _meta: null } });
    return send({ id: m.id, error: { code: -32601, message: "not handled by probe" } });
  }
  if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await call("initialize", { clientInfo: { name: "dmbench-probe", version: "0.0.0" }, capabilities: { experimentalApi: true, requestAttestation: false, extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } });
send({ method: "initialized" });
await call("skills/extraRoots/set", { extraRoots: [`${R}/bundle/skills`] });
const sessionConfig = (tag) => ({
  mcp_servers: { dmbench: { command: "node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/codex-mcp-${tag}.jsonl`], env: { PROBE_TAG: tag } } },
  hooks: { SessionStart: [{ hooks: [{ type: "command", command: `${R}/bin/record-hook.sh codex` }] }] },
});
for (const approvalPolicy of ["on-request", "never"]) {
  const t = await call("thread/start", { cwd: `${R}/project`, approvalPolicy, sandbox: "read-only", developerInstructions: "Probe instructions.", config: sessionConfig(approvalPolicy), dynamicTools: [{ type: "function", name: "dmbench_dynamic", description: "probe", inputSchema: { type: "object", properties: {} } }] });
  const threadId = t.result?.thread?.id;
  if (!threadId) break;
  await sleep(4000);
  await call("mcpServerStatus/list", { threadId });
  await call("mcpServer/tool/call", { threadId, server: "dmbench", tool: "dmbench_ping", arguments: {} });
  await call("mcpServer/tool/call", { threadId, server: "dmbench", tool: "dmbench_ask", arguments: {} });
  await call("mcpServer/resource/read", { threadId, server: "dmbench", uri: "ui://dmbench/app.html" });
}
await call("skills/list", { cwds: [`${R}/project`], forceReload: true });
await call("hooks/list", { cwds: [`${R}/project`] });
server.stdin.end(); await sleep(1000); server.kill(); console.log("PROBE-DONE"); process.exit(0);
