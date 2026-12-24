// Agent SDK probe: streaming input, permission callback, hook callback, in-process
// MCP tool, interrupt, model and permission-mode switch, session helpers.
// Usage: node sdk_scenario.mjs <bundled|installed> <output.jsonl>
import { query, tool, createSdkMcpServer, listSessions, getSessionMessages, getSessionInfo, forkSession } from '@anthropic-ai/claude-agent-sdk';
import { appendFileSync, writeFileSync } from 'node:fs';

const [which, out] = process.argv.slice(2);
const cwd = '/private/tmp/dmbench-probes/claude-code-control/project';
writeFileSync(out, '');
const rec = (dir, msg) => appendFileSync(out, JSON.stringify({ dir, msg }) + '\n');
const note = (t, v) => { rec('note', v === undefined ? t : { [t]: v }); console.log(t, v === undefined ? '' : JSON.stringify(v).slice(0, 220)); };

// A queue turns "send the next prompt" into the async iterable query() wants.
const pending = []; let wake;
async function* input() {
  for (;;) {
    while (!pending.length) await new Promise((r) => (wake = r));
    const next = pending.shift();
    if (next === null) return;
    yield next;
  }
}
const send = (content) => { pending.push(content === null ? null : { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }); wake?.(); };

const mini = createSdkMcpServer({ name: 'bench', version: '0.0.1', tools: [
  tool('host_time', 'Returns the time as known by the host application.', {}, async () => ({ content: [{ type: 'text', text: 'It is teatime.' }] })),
] });

const options = {
  cwd, model: 'haiku', includePartialMessages: true, settingSources: ['project', 'local'], strictMcpConfig: true,
  mcpServers: { bench: mini }, permissionMode: 'default', thinking: { type: 'adaptive', display: 'summarized' },
  hooks: { PostToolUse: [{ hooks: [async (i) => { note('sdk_hook PostToolUse', { tool_name: i.tool_name }); return {}; }] }] },
  canUseTool: async (toolName, toolInput, o) => {
    note('canUseTool', { toolName, toolInput, options: { ...o, signal: undefined } });
    return { behavior: 'allow' };
  },
  ...(which === 'installed' ? { pathToClaudeCodeExecutable: '/Users/<user>/.local/bin/claude' } : {}),
};

const q = query({ prompt: input(), options });
const messages = q[Symbol.asyncIterator]();
async function untilResult(onMessage) {
  for (;;) {
    const { value, done } = await messages.next();
    if (done) throw new Error('stream ended');
    rec('out', value);
    onMessage?.(value);
    if (value.type === 'result') { note('result', { subtype: value.subtype, result: String(value.result).slice(0, 120), cost: value.total_cost_usd }); return value; }
  }
}
const turn = async (text) => { note('turn', text); send(text); return untilResult(); };

const init = await q.initializationResult();
note('accountInfo_keys', Object.keys(init.account));
note('account', { apiProvider: init.account.apiProvider, apiKeySource: init.account.apiKeySource, tokenSource: init.account.tokenSource });
note('version', init.claude_code_version);

let sessionId;
send('Call the host_time tool and tell me what it says in one line.');
await untilResult((m) => { if (m.type === 'system' && m.subtype === 'init') { sessionId = m.session_id; note('init', { apiKeySource: m.apiKeySource, claude_code_version: m.claude_code_version, model: m.model }); } });

if (which === 'installed') {
  await turn('Run `touch sdk.txt` with Bash. Reply with one word.');

  note('turn', 'long count, then q.interrupt()');
  send('Count from 1 to 500, one number per line, no other text.');
  let deltas = 0, asked;
  await untilResult((m) => {
    if (m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta' && ++deltas === 2) asked = q.interrupt();
  });
  note('interrupt_receipt', await asked);

  // Control calls resolve only while the output is being read, so read in parallel.
  const reading = [];
  const call = async (name, promise) => { reading.push(name); note(name, (await promise) ?? 'resolved'); };
  const switches = (async () => {
    await call('setModel', q.setModel('sonnet'));
    await call('setPermissionMode', q.setPermissionMode('acceptEdits'));
    send('Which model are you? One line.');
  })();
  note('turn', 'after setModel and setPermissionMode');
  await untilResult();
  await switches;

  await q.setModel('haiku');
  const usage = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
  const context = q.getContextUsage({ detail: 'summary' });
  send('Reply with exactly: done');
  await untilResult();
  const u = await usage;
  note('usage_keys', Object.keys(u));
  note('usage_rate_limit_windows', u.rate_limits && Object.entries(u.rate_limits).filter(([, v]) => v).map(([k]) => k));
  note('context_keys', Object.keys(await context));
}
send(null);
for await (const m of messages) rec('out', m);

if (which === 'installed') {
  const sessions = await listSessions({ dir: cwd });
  note('listSessions_count', sessions.length);
  note('listSessions_first_keys', Object.keys(sessions[0]));
  note('getSessionInfo', await getSessionInfo(sessionId, { dir: cwd }));
  const history = await getSessionMessages(sessionId, { dir: cwd });
  note('getSessionMessages', { count: history.length, first_keys: Object.keys(history[0]), types: [...new Set(history.map((h) => h.type))] });
  note('forkSession', await forkSession(sessionId, { dir: cwd, title: 'sdk fork probe' }));
}
note('session', sessionId);
process.exit(0);
