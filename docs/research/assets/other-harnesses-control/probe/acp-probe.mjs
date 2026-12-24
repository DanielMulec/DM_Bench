// Minimal ACP (protocol version 1) client used to capture what an ACP server sends.
// Usage: node acp-probe.mjs <out.jsonl> <plan.json> -- <command> [args...]
// Every line written to <out.jsonl> is {t, dir, msg}; dir is "client->agent" or "agent->client".
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createInterface } from "node:readline";

const [outPath, planPath, , command, ...args] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planPath, "utf8"));
const projectDir = resolve(plan.cwd);
const started = Date.now();
writeFileSync(outPath, "");
const log = (dir, msg) => appendFileSync(outPath, JSON.stringify({ t: Date.now() - started, dir, msg }) + "\n");

const agent = spawn(command, args, { cwd: projectDir, stdio: ["pipe", "pipe", "pipe"] });
agent.stderr.on("data", (d) => process.stderr.write(d));
agent.on("exit", (code) => console.log("agent exited", code));

const pending = new Map();
let nextId = 1;
let onUpdate = () => {};
const send = (msg) => { log("client->agent", msg); agent.stdin.write(JSON.stringify(msg) + "\n"); };
const request = (method, params) => new Promise((done) => {
  const id = nextId++;
  pending.set(id, done);
  send({ jsonrpc: "2.0", id, method, params });
});
const insideProject = (p) => resolve(p).replace("/private/tmp/", "/tmp/").startsWith(projectDir.replace("/private/tmp/", "/tmp/") + sep);

let permissionAnswer = "allow_once";
function answer(msg) {
  const { id, method, params } = msg;
  if (method === "session/request_permission") {
    if (permissionAnswer === "none") return; // leave it open, e.g. to cancel the turn while it waits
    const option = params.options.find((o) => o.kind === permissionAnswer) ?? params.options[0];
    return send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId: option.optionId } } });
  }
  if (method === "fs/read_text_file" && insideProject(params.path)) {
    return send({ jsonrpc: "2.0", id, result: { content: readFileSync(params.path, "utf8") } });
  }
  if (method === "fs/write_text_file" && insideProject(params.path)) {
    writeFileSync(params.path, params.content);
    return send({ jsonrpc: "2.0", id, result: {} });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: "not handled by probe" } });
}

createInterface({ input: agent.stdout }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return log("agent->client", { nonJson: line }); }
  log("agent->client", msg);
  if (msg.method && msg.id !== undefined) return answer(msg);
  if (msg.method) return onUpdate(msg);
  pending.get(msg.id)?.(msg);
  pending.delete(msg.id);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const init = await request("initialize", {
  protocolVersion: 1,
  clientInfo: { name: "dmbench-probe", version: "0.0.0" },
  clientCapabilities: plan.clientCapabilities ?? { fs: { readTextFile: true, writeTextFile: true } },
});
let sessionId;
for (const step of plan.steps) {
  console.log("step", JSON.stringify(step));
  if (step.permission) permissionAnswer = step.permission;
  if (step.do === "new") {
    const res = await request("session/new", { cwd: projectDir, mcpServers: [] });
    sessionId = res.result?.sessionId;
  } else if (step.do === "prompt") {
    const turn = request("session/prompt", { sessionId, prompt: [{ type: "text", text: step.text }] });
    if (step.cancelAfter) {
      // cancel a few seconds after the first update whose kind matches step.cancelAfter
      await new Promise((seen) => {
        onUpdate = (m) => { if (m.params?.update?.sessionUpdate === step.cancelAfter) seen(); };
        turn.then(seen);
      });
      await sleep(step.cancelDelayMs ?? 3000);
      send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
      onUpdate = () => {};
    }
    if (step.steer) {
      // send a second session/prompt while the first turn is still running
      await new Promise((seen) => {
        onUpdate = (m) => { if (m.params?.update?.sessionUpdate === step.steer.after) seen(); };
        turn.then(seen);
      });
      await sleep(step.steer.delayMs ?? 2000);
      onUpdate = () => {};
      await request("session/prompt", { sessionId, prompt: [{ type: "text", text: step.steer.text }] });
    }
    await turn;
  } else if (step.do === "call") {
    const params = { ...step.params };
    if (params.sessionId === "$current") params.sessionId = sessionId;
    if (params.sessionId === "$saved") params.sessionId = readFileSync(plan.sessionFile, "utf8").trim();
    if (params.cwd === "$project") params.cwd = projectDir;
    const res = await request(step.method, params);
    if (step.adopt) sessionId = res.result?.sessionId ?? params.sessionId;
  } else if (step.do === "save") {
    writeFileSync(plan.sessionFile, sessionId);
  } else if (step.do === "sleep") {
    await sleep(step.ms);
  }
}
await sleep(1500);
agent.stdin.end();
await sleep(1500);
agent.kill();
console.log("PROBE-DONE");
process.exit(0);
