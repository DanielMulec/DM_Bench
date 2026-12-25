# The brief both scouts worked from

Sent once per app, with the app name, clone path and report path swapped (`references/t3code` and `references/orca`; reports under `references/snapshots/2026-12-25/machine-changes-<app>/report.md`).

> You are reading the source code of <App> to answer questions for a design decision in another project, DM Bench. DM Bench is a desktop app (planned, not yet built) that drives coding harnesses (Claude Code, Antigravity, Pi, Codex) without a terminal. <App> is an existing app that does the same. Its code is a shallow clone at /Users/danielmulec/Projekte/DM_Bench/<clone>. A second scout covers <other app>; you cover <App> only.
>
> **What the result is for.** Daniel (the owner) is about to decide what a harness may change on the user's machine while DM Bench drives it: which effects DM Bench allows, prevents or shows to the user. Before each question is put to him, he sees how <App> handles the same thing. Your report is that comparison. A wrong claim leads to a wrong decision, so every claim needs the file path and line number where you read it, with the line's text quoted. He reads the report on a screen next to other documents, so keep it short and plain: no tables wider than three columns, no long quotations.
>
> **This is a report, not a change.** Read only. Change nothing in the clone or in the DM Bench checkout, apart from writing your one report file. Do not start <App>, a harness, or any other app: everything is answered from the code, and each claim is "read, not run". If the code leaves a question open, say so in the report under that question; do not run anything to close it.
>
> **The questions.** For each, a one-line verdict first, then the evidence. Where <App> does nothing, say "Not found" and name the folders and search terms used.
>
> 1. Trust question of its own: when the user adds or opens a project folder for the first time, does <App> ask anything like "do you trust this folder?" before a harness runs there? Does it show which files of the folder can run code (hooks, MCP config)?
> 2. Claude Code, which settings load: how <App> starts Claude Code (Agent SDK `query` options, or `claude` flags); which `settingSources` / `--setting-sources` it passes, and whether a folder's `.claude/settings.json` hooks and `.mcp.json` servers therefore load; anything about trust (`hasTrustDialogAccepted`, writing to `~/.claude.json`); `CLAUDE_CONFIG_DIR` or another variable that moves where Claude Code keeps its files.
> 3. Writes into the harnesses' own configuration: any write by <App> to a file a harness owns in the home folder or the project folder (`~/.claude.json`, `~/.claude/settings.json`, `.claude/settings.local.json`, `~/.codex/config.toml`, Pi's `~/.pi/`, Gemini/Antigravity's folders, `.mcp.json`, hooks, skills, plugins, MCP entries). For each: which file, what content, when, and whether the user is asked or told.
> 4. Codex trust: how <App> starts Codex (app server, flags, `-c` overrides, `CODEX_HOME`); whether it sets or avoids the project trust level, and whether it moves `CODEX_HOME`.
> 5. Conversation files and retention: left where the harness puts them, or redirected; any retention setting changed, in particular `cleanupPeriodDays` (an earlier reading found no change: confirm or correct).
> 6. Self-update of a harness: stopped or steered while driven (`DISABLE_AUTOUPDATER`, `AGY_CLI_DISABLE_AUTO_UPDATE`, a pinned version, a bundled copy); does <App> install or update a harness for the user?
> 7. Antigravity / Gemini and Pi: how each is started, and anything from questions 2 to 6 that applies.
> 8. Shown to the user: any place where <App> tells the user what a harness or <App> itself changed outside the project folder, or warns before such a change.
>
> Also note anything else come across where <App> or a harness it drives changes the machine outside the project folder; no hunt for more.
>
> **How to work.** Search with `rg` inside the clone; leave out tests, fixtures, generated code and translation files when judging behaviour, and say so. Open each hit and read around it before citing it. For each yes, check a second place that confirms it; for each "Not found", at least two different search terms. Mark own conclusions as "Inferred". Record the app's version and the clone's commit at the top.
>
> **Output.** The report file, created in the first minutes with the eight headings and filled in section by section. The folder is gitignored; commit nothing. Done when all eight sections have a verdict and evidence, or a "Not found" with its search scope. Last message: the report's path, the eight one-line verdicts, what could not be settled from the code, and what was not read.
