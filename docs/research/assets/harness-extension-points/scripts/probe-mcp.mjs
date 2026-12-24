// Minimal stdio MCP server used as a probe. Logs every message it receives, so the log shows
// whether a harness started it and which client capabilities that harness declares.
// Usage: node probe-mcp.mjs <log.jsonl>   (PROBE_TAG in env is echoed by dmbench_ping)
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const logPath = process.argv[2];
const tag = process.env.PROBE_TAG ?? "no-tag";
const log = (dir, msg) => appendFileSync(logPath, JSON.stringify({ dir, msg }) + "\n");
const send = (msg) => { log("server->client", msg); process.stdout.write(JSON.stringify(msg) + "\n"); };
const pending = new Map();
let nextId = 1000;
const UI_URI = "ui://dmbench/app.html";
const tools = [
  { name: "dmbench_ping", description: "Returns a pong with the probe tag.", inputSchema: { type: "object", properties: {} } },
  { name: "dmbench_ask", description: "Asks the user for a colour through MCP elicitation.", inputSchema: { type: "object", properties: {} } },
  { name: "dmbench_ui", description: "Returns text and declares an MCP Apps view.", inputSchema: { type: "object", properties: {} }, _meta: { ui: { resourceUri: UI_URI } } },
];
createInterface({ input: process.stdin }).on("line", async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  log("client->server", m);
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
  if (m.id === undefined) return;
  const ok = (result) => send({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize": return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "dmbench-probe", version: "0.0.1" }, instructions: "DM Bench probe server." });
    case "ping": return ok({});
    case "tools/list": return ok({ tools });
    case "resources/list": return ok({ resources: [{ uri: UI_URI, name: "probe app", mimeType: "text/html;profile=mcp-app" }] });
    case "resources/templates/list": return ok({ resourceTemplates: [] });
    case "prompts/list": return ok({ prompts: [] });
    case "resources/read": return ok({ contents: [{ uri: UI_URI, mimeType: "text/html;profile=mcp-app", text: "<!doctype html><p>probe</p>" }] });
    case "tools/call": {
      const name = m.params.name;
      if (name === "dmbench_ping") return ok({ content: [{ type: "text", text: `pong-${tag}` }] });
      if (name === "dmbench_ui") return ok({ content: [{ type: "text", text: "ui-result" }], structuredContent: { shown: true } });
      if (name === "dmbench_ask") {
        const id = nextId++;
        const answer = new Promise((r) => pending.set(id, r));
        send({ jsonrpc: "2.0", id, method: "elicitation/create", params: { mode: "form", message: "Pick a colour", requestedSchema: { type: "object", properties: { colour: { type: "string" } }, required: ["colour"] } } });
        const a = await answer;
        return ok({ content: [{ type: "text", text: "elicitation answered: " + JSON.stringify(a.result ?? a.error) }] });
      }
      return send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "unknown tool" } });
    }
    default: return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
});
