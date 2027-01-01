# DeepSeek Flash: what DeepSeek itself says

For the agent about to launch or write for a child on `opencode-go/deepseek-v4.1-flash`; `.pi/settings.json` sets its uses. Claude children: `docs/agents/briefs.md`.

Taken from DeepSeek's own pages as read on 29 December 2026; local copies in `references/snapshots/2026-12-29/deepseek-prompting/`. DeepSeek's API calls the model `deepseek-flash`, which is DeepSeek-V4.1-Flash-1214 there. A child reaches it as `opencode-go/deepseek-v4.1-flash` through Daniel's OpenCode Go subscription; pi's model list names it "DeepSeek V4.1 Flash 1214". pi's `deepseek` provider bills each token, so `subagents.modelScope` in `.pi/settings.json` leaves it out. Whether OpenCode's gateway passes each behaviour below unchanged is not run.

## What DeepSeek has not published

DeepSeek has published no guide on wording a prompt or brief for `deepseek-flash`; none turned up in its API docs, model cards, or the `deepseek-ai/deepseek-recipe` and `deepseek-ai/deepseek-harness` repos. So `docs/agents/briefs.md` and `docs/agents/claude-fixes.md` are Anthropic's measurements on Claude, and the same wording on DeepSeek is untested. Where a DeepSeek child behaves oddly, run the plain brief first and change one thing at a time.

## What DeepSeek states

- **Thinking is on by default, at effort `high`.** The API takes `low`, `high` or `max`; other names map: `minimal` and `low` to `low`; `medium`, `high` and `xhigh` to `high`; `max` and `ultra` to `max`. So `medium` and `xhigh` both run as `high`, and only `low`, `high` and `max` differ. How pi sends a level is not run here. The weights' prompt format takes a number from 1 to 100: `low` 50, `high` 75, `max` 100.
- **Sampling.** In thinking mode `temperature`, `presence_penalty` and `frequency_penalty` have no effect and raise no error. `top_p` takes effect on `deepseek-flash` only in thinking mode, from 0.95 to 1.0. The model card recommends `temperature` 1.0, `top_p` 1.0, a 1M-token context and `max_tokens` of at least 256K.
- **Instructions.** `deepseek-flash` reads a `system` message in the middle of a conversation as an update of the system prompt: the latest wins where instructions conflict, earlier ones can still apply where they do not. `deepseek-v4-pro` reads only the system prompt at the start. A `system` message cannot sit between a tool call and its result.
- **Tool calls in thinking mode.** A request that carries `tools` must send back every earlier turn's `reasoning_content`, or the API answers 400. A request without `tools` may drop it.
- **JSON output.** The prompt needs the word "json" and an example of the shape, `max_tokens` has to leave room, and output that is not JSON comes back as blank `content`: retry on blank.
- **Context cache.** A request hits the cache only where its start fully matches a prefix unit stored from an earlier request.

## Sources

Fetched 29 December 2026; local copies in `references/snapshots/2026-12-29/deepseek-prompting/` (local-only, in the main checkout).

- Thinking Mode (effort, sampling, `reasoning_content`): https://api-docs.deepseek.com/guides/thinking_mode
- Tool Calls (mid-conversation system messages): https://api-docs.deepseek.com/guides/tool_calls
- List Models (`system_prompt_update` per model): https://api-docs.deepseek.com/api/list-models
- JSON Output: https://api-docs.deepseek.com/guides/json_mode
- Context Caching: https://api-docs.deepseek.com/guides/kv_cache
- Models & Pricing (what `deepseek-flash` is): https://api-docs.deepseek.com/quick_start/pricing
- Model card, recommended sampling: https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214
- Numeric effort (1 to 100): https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214/blob/main/encoding/README.md
