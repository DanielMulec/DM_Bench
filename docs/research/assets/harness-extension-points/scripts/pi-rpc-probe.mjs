// Drives `pi --mode rpc`: everything session-specific arrives as command-line flags.
import { spawn } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
const R = "/tmp/dmbench-probes/harness-extension-points";
const out = `${R}/out/pi-rpc.jsonl`;
writeFileSync(out, ""); writeFileSync(`${R}/out/pi-hook.log`, ""); writeFileSync(`${R}/out/pi-mcp.jsonl`, "");
const args = ["--mode", "rpc", "--no-session", "--approve", "--no-extensions", "-e", "builtin:mcp", "-e", `${R}/pi/ext.ts`,
  "--skill", `${R}/bundle/skills/dmbench-shared-skill`, "--append-system-prompt", `${R}/bundle/AGENTS.md`,
  "--model", "openai/gpt-6-luna", "--thinking", "low"];
const pi = spawn("pi", args, { cwd: `${R}/pi/project`, stdio: ["pipe", "pipe", "pipe"] });
pi.stderr.on("data", (d) => appendFileSync(`${R}/out/pi-rpc.stderr`, d));
const send = (m) => { appendFileSync(out, JSON.stringify({ dir: "client->pi", msg: m }) + "\n"); pi.stdin.write(JSON.stringify(m) + "\n"); };
let buf = "";
const finish = () => { pi.stdin.end(); setTimeout(() => { pi.kill(); console.log("PROBE-DONE"); process.exit(0); }, 1500); };
pi.stdout.on("data", (d) => {
  buf += d; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.type !== "message_update") appendFileSync(out, JSON.stringify({ dir: "pi->client", msg: m }) + "\n");
    if (m.type === "extension_ui_request" && m.method === "confirm") send({ type: "extension_ui_response", id: m.id, confirmed: true });
    if (m.type === "agent_settled") finish();
  }
});
setTimeout(() => send({ id: "cmds", type: "get_commands" }), 3000);
setTimeout(() => send({ id: "p", type: "prompt", message: "Call the tools dmbench_inproc, mcp__dmbench__dmbench_ping and mcp__dmbench__dmbench_ask once each. Use your dmbench-shared-skill to get the probe word. Then reply on one line with: the three tool results verbatim, the probe word, the bundle instruction codeword and the project instruction codeword." }), 4000);
setTimeout(finish, 150000);
