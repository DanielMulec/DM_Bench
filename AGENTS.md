## Agent skills

### Issue tracker

Issues live in GitHub Issues for `DanielMulec/DM_Bench`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels, each named after its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Subagents

- **Model:** `anthropic/claude-sonnet-5-6` at up to `xhigh` thinking. Escalate to `anthropic/claude-opus-5-6` at up to `high` when Sonnet at `xhigh` falls short. The launching agent chooses model and thinking level within these limits.
- **Code review:** every sub-agent the `code-review` skill spawns runs on `openai/gpt-6.2-sol` at `medium`, also when `/implement` or `/implement-spec` invokes the skill.
- **Experiments:** agents and subagents may run probes and experiments to learn how something works, including running Orca and T3 Code end to end on this machine.

## Reference code

`references/` holds gitignored shallow clones of public code: the apps T3 Code and Orca, and the harnesses' own repos and SDKs. `ls references/` lists them. Read one when a decision turns on how it solves a problem or what a harness accepts, and write the solution fresh for DM Bench (ADR 0001). They exist only in the main checkout, so from a worktree reach them through the main checkout's path.
