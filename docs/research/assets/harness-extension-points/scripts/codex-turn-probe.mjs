// One cheap model turn on the user's own Codex sign-in: per-session MCP server, dynamic tool,
// extra skill root, developer instructions and a session hook. The user's config is not written.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/codex-turn.jsonl`;
writeFileSync(out, "");
const log = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + "\n");
const userServers = [...readFileSync(`${homedir()}/.codex/config.toml`, "utf8").matchAll(/^\[mcp_servers\.("?)([A-Za-z0-9_-]+)\1\]/gm)].map((m) => m[2]);
const server = spawn("codex", ["app-server", "--stdio", "--disable", "plugins", "--disable", "apps"], { cwd: `${R}/project-plain`, stdio: ["pipe", "pipe", "ignore"] });
const pending = new Map(); let id = 1; let done;
const finished = new Promise((r) => (done = r));
const send = (m) => { log("client->server", m); server.stdin.write(JSON.stringify(m) + "\n"); };
const call = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); send({ id: i, method, params }); setTimeout(() => res({ error: "probe timeout" }), 60000); });
createInterface({ input: server.stdout }).on("line", (line) => {
  const m = JSON.parse(line); log("server->client", m);
  if (m.method === "turn/completed") done();
  if (m.method && m.id !== undefined) {
    if (m.method === "item/tool/call") return send({ id: m.id, result: { contentItems: [{ type: "inputText", text: "dynamic-ok" }], success: true } });
    if (m.method === "mcpServer/elicitation/request") return send({ id: m.id, result: { action: "accept", content: {}, _meta: null } });
    return send({ id: m.id, error: { code: -32601, message: "not handled by probe" } });
  }
  if (m.id !== undefined) { pending.get(m.id)?.(m); pending.delete(m.id); }
});
await call("initialize", { clientInfo: { name: "dmbench-probe", version: "0.0.0" }, capabilities: { experimentalApi: true, requestAttestation: false } });
send({ method: "initialized" });
await call("skills/extraRoots/set", { extraRoots: [`${R}/bundle/skills`] });
const config = {
  mcp_servers: Object.fromEntries(userServers.map((n) => [n, { enabled: false }])),
  hooks: { SessionStart: [{ hooks: [{ type: "command", command: `${R}/bin/record-hook.sh codex` }] }], state: { "/<session-flags>/config.toml:session_start:0:0": { trusted_hash: "sha256:f2c86d2099ede86c3f09b6889e1b7ff39926cff8237c75fc0030819b00e83432" } } },
};
config.mcp_servers.dmbench = { command: "node", args: [`${R}/bin/probe-mcp.mjs`, `${R}/out/codex-mcp-turn.jsonl`], env: { PROBE_TAG: "turn" } };
const t = await call("thread/start", { cwd: `${R}/project-plain`, model: "gpt-6-luna", approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true, developerInstructions: "The developer instruction codeword is CERULEAN.", config, dynamicTools: [{ type: "function", name: "dmbench_dynamic", description: "DM Bench probe tool supplied by the client.", inputSchema: { type: "object", properties: {} } }] });
const threadId = t.result?.thread?.id;
if (threadId) {
  await call("turn/start", { threadId, effort: "low", input: [{ type: "text", text_elements: [], text: "Call the dmbench_dynamic tool and the dmbench_ping tool once each. Use your dmbench-shared-skill to get the probe word. Then reply on one line with: both tool results, the probe word, and the developer instruction codeword." }] });
  await Promise.race([finished, new Promise((r) => setTimeout(r, 120000))]);
}
server.stdin.end(); await new Promise((r) => setTimeout(r, 1000)); server.kill(); console.log("PROBE-DONE"); process.exit(0);
