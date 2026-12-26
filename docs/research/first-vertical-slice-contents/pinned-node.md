# Pinned Node probe report

**Summary for a non-programmer:** Yes: pnpm can download Node 24.24.0 by itself (53 MB, once) from a line in `package.json`, and everything started through pnpm (scripts, tools, install steps, Git hooks that call `pnpm exec`) then uses it, in one project or several. Plain `node` typed in a terminal still gives Homebrew's 26.11.1 unless pnpm's optional shims are set up, and nothing was run to test that. The only thing a developer must install by hand is pnpm itself (here from Homebrew) and the Node that pnpm needs to start (the 26.11.1 already present); Node 24 itself needs no manual install.

## Versions
v26.11.1
12.29.0
## Q1 pnpm fetches and uses the pinned Node
Scratch: ~/Projekte/dm-bench-scratch/pinned-node/q1 (package.json: `devEngines.runtime = {name:node, version:24.24.0, onFail:download}`, local file: dep `vtool` whose bin is `#!/usr/bin/env node` printing process.version, scripts `show` and `postinstall`). System node v26.11.1, pnpm 12.29.0, both /opt/homebrew/bin.

observed `pnpm install` (taskpolicy -b): `Downloading node@runtime:24.24.0: 53.18 MB/53.18 MB, done` ... `. postinstall: postinstall sees v24.24.0` ... `Done in 9.7s`.

observed results after install:
| context | command | output |
|---|---|---|
| package.json script | `pnpm run show` | v24.24.0 |
| exec | `pnpm exec node --version` | v24.24.0 |
| dependency binary | `pnpm exec vtool` | vtool sees v24.24.0 |
| lifecycle | postinstall (during install) | postinstall sees v24.24.0 |
| plain | `node --version` in same folder | v26.11.1 (/opt/homebrew/bin/node) |

Plain `node` stays system Node: the docs' claim that a bare node follows the pin needs pnpm's global shims (`pnpm shim add node`, `globalShims`); no shim is on this machine (~/Library/pnpm/bin is empty) and I did not set one up (it would change the machine). Not run.

Where it lives (observed): `node_modules/.pnpm/node@runtime+24.24.0/node_modules/node/bin/node` (122,846,176 bytes; whole folder 183M via `du -sh`, a real copy, 1 hard link), linked as `node_modules/.bin/node`. Download was 53.18 MB (tarball). Lockfile `pnpm-lock.yaml` records `node@runtime:24.24.0` with integrity sha256-xs4Z4eNk3XPpqEjH85kmG522+MCECkvb81BQ1uw7v7o= (observed). So each project checkout holds its own ~183M Node copy (inferred from 1 link; a second project would show whether the store avoids re-download: see Q2 for a second install). pnpm store ~/Library/pnpm/store/v11 is 12G and cache ~/Library/Caches/pnpm 37G (pre-existing, other work; the Node tarball's exact store location not isolated).
Docs: `useNodeVersion` and `executionEnv.nodeVersion` do not appear in the pnpm 12 pages (see docs section); the `devEngines.runtime` route is the documented one. `pnpm env` is deprecated.

**Verdict Q1: yes.** With `devEngines.runtime` + `onFail: download`, `pnpm install` fetches Node 24.24.0 (53 MB download, 183 MB in node_modules) and scripts, `pnpm exec`, dependency bins and postinstall all run on it; plain `node` outside pnpm still gives 26.11.1.
## Q2 Workspace
Scratch: q2 with root package.json naming Node once (`devEngines.runtime` node 24.24.0, download), `pnpm-workspace.yaml` (`packages: [packages/*]`), packages `a` and `b`, each with script `v` = `node -p process.version` text. Neither package names Node.
observed `pnpm install`: `Packages: +1 (100% reused)`, `Done in 1s` (no download: the Node was taken from the pnpm store, filled by Q1; so a second project does not re-download). Only root gets `node_modules/node`.
observed: `pnpm -r run v` -> `a script sees v24.24.0`, `b script sees v24.24.0`; `pnpm --filter b run v` -> `b script sees v24.24.0`; inside packages/a: `pnpm run v` -> v24.24.0 and `pnpm exec node --version` -> v24.24.0.
**Verdict Q2: yes.** Naming Node once in the root package.json is enough for `pnpm -r run`, `pnpm --filter` and runs from inside a package; a second project reuses the store copy without a download.
## Q3 Git hook
Scratch: q3 (git init, same devEngines.runtime pin, after `pnpm install`), `.git/hooks/pre-commit` printing `pnpm exec node --version` and `node --version` (+ `command -v node`).
observed, commit from this shell: `hook: pnpm exec node -> v24.24.0` / `hook: node -> v26.11.1 (/opt/homebrew/bin/node)`.
observed, `env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin git commit`: identical (v24.24.0 / v26.11.1).
observed extra, same without /opt/homebrew/bin on PATH: `pnpm: command not found`, `node: command not found` (commit still succeeded, hook only echoed).
**Verdict Q3:** In a hook, `pnpm exec node` sees the pinned 24.24.0 in both shells; plain `node` sees Homebrew 26.11.1 in both (inferred: so a hook must call node through `pnpm exec`/`pnpm run`, and pnpm itself must be on the hook's PATH).

## Q4 Mismatch without download (system Node 26.11.1)
Scratch q4/*, each `pnpm install`; "strict" first tried as `.npmrc engine-strict=true`.
observed:
| setting | default | `.npmrc engine-strict=true` |
|---|---|---|
| `engines.node` "24.24.0" | WARN `Unsupported engine ... wanted: {"node":"24.24.0"} (current: {"node":"26.11.1"})`, exit 0 | same WARN, exit 0 (.npmrc key ignored by pnpm 12) |
| `engines.node` ">=24 <25" | WARN same form, exit 0 | same WARN, exit 0 |
| `devEngines.runtime` onFail "error" (24.24.0) | exit 1 `ERR_PNPM_BAD_RUNTIME_VERSION: This project requires Node.js 24.24.0. Your current Node.js is v26.11.1` | same, exit 1 |
| same, version ">=24 <25" | exit 1, same error | - |
| onFail "warn" | `[WARN] This project requires Node.js 24.24.0. Your current Node.js is v26.11.1`, exit 0 | same, exit 0 |
| onFail "ignore" | silent, exit 0 | - |
Strict via the right channel (observed): `engineStrict: true` in pnpm-workspace.yaml, or `pnpm install --engine-strict`, with `engines.node` either "24.24.0" or ">=24 <25": exit 1, `ERR_PNPM_UNSUPPORTED_ENGINE ... wanted ... (current: {"node":"26.11.1"})`. Docs (read, not run, settings/cli): engineStrict default false.
Note: `devEngines.runtime` with `onFail: download` never mismatches (Q1); error/warn/ignore apply only when no download is allowed. The error text names `runtimeOnFail` as the override.
**Verdict Q4:** `engines.node` only warns (exit 0) by default, and a `.npmrc` `engine-strict=true` does not change that in pnpm 12.29.0; it fails only with `engineStrict: true` in pnpm-workspace.yaml or `--engine-strict`. `devEngines.runtime` with `onFail: "error"` fails the install (exit 1), `"warn"` warns, for exact and range alike.
## Q5 node:sqlite
Pages (fetched 2026-12-26, copies beside report): https://nodejs.org/docs/v24.24.0/api/sqlite.html and https://nodejs.org/docs/v26.11.1/api/sqlite.html. Both: "Stability: 1.2 - Release candidate", imported as `node:sqlite` (only under the `node:` scheme), no flag mentioned; history: "v23.4.0, v22.13.0: no longer behind --experimental-sqlite but still experimental"; v24.15.0 (24 page) / v25.7.0 (26 page) "SQLite is now a release candidate".
**Verdict Q5 (read, not run for 24):** yes, `node:sqlite` loads without a flag in both 24.24.0 and 26.11.1. Observed on 26.11.1: `require('node:sqlite')` exports Database, DatabaseSync, Statement, StatementSync, Session, constants, backup. Inferred difference to watch: the 26.11.1 page's examples use `Database` where the 24.24.0 page uses `DatabaseSync` (54 vs 1 mentions of DatabaseSync); both names exist on 26, but I did not check `Database` exists on 24.24.0, so code written against 26 could differ from 24 (not run on 24 in this probe; it could be run in q1 with the pinned node: not done).

## Q6 Other routes (read only, nothing installed)
- `brew info node@24` (observed, ran): `node@24: stable 24.24.0 (bottled) (Formula) [keg-only]`, Not installed; caveat: "node@24 is keg-only, which means it was not symlinked into /opt/homebrew, because this is an alternate version of another formula." Inferred: Homebrew would give exactly 24.24.0 today but is a machine-wide install whose bin would need PATH handling (/opt/homebrew/opt/node@24/bin), against the decision already made. (Also seen: Homebrew lists installed node 26.11.1 → 26.15.1_2 upgrade available.)
- Electron: read, not run: https://www.electronjs.org/docs/latest/api/environment-variables (copy: electron-env.html): `ELECTRON_RUN_AS_NODE` "Starts the process as a normal Node.js process", accepting Node CLI options except a few OpenSSL flags (Electron uses BoringSSL). Inferred: running a script with the Electron binary this way would use the Node bundled in Electron, but it is Electron's build (BoringSSL crypto, Electron's native module ABI), not a stock Node; I did not run it.
**Verdict Q6:** `node@24` exists in Homebrew at exactly 24.24.0 but keg-only (not linked, not on PATH); Electron's own Node can run a script via `ELECTRON_RUN_AS_NODE=1` per Electron's docs, not run.
## Docs fetched (2026-12-26, copies beside this report)
pnpm-cli-env.html, pnpm-cli-runtime.html, pnpm-package_json.html, pnpm-settings.html, pnpm-settings-cli.html, pnpm-workspace_yaml.html (all from https://pnpm.io/...).
- read, not run: package_json page: `devEngines.runtime` with `onFail: "download"`: "pnpm install resolves your specified range ... exact version (and checksum) saved in the lockfile. Scripts use the local runtime." "Since v12.0.0-rc.2, a bare node run from inside the project also follows this pin ... can be turned off with globalShims, or skipped with PNPM_SHIM_BYPASS=1" (see "project-aware global bins").
- read, not run: cli/env page: `pnpm env` is deprecated, use `pnpm runtime`. cli/runtime: `pnpm runtime set node <v>` writes devEngines.runtime; Node runtime does not install npm/npx/corepack; release metadata cached so a once-resolved pin works offline.
- read, not run: settings/cli: `engineStrict` (default false: warn only), `nodeVersion` (only used for checking `engines`), `runtime`, `runtimeOnFail`. Neither `useNodeVersion` nor `executionEnv` occur in any fetched pnpm 12 docs page (grep): not documented for this version.
- Pre-existing pnpm dirs before probe: store ~/Library/pnpm/store/v11.

## Addendum Q5 (observed afterwards)
`pnpm exec node -p "process.version+' '+Object.keys(require('node:sqlite'))..."` in q1 printed the pinned Node's result: see below.
v24.24.0 DatabaseSync,StatementSync,Session,constants,backup
Observed: on 24.24.0 `node:sqlite` loads without a flag but exports only DatabaseSync, StatementSync, Session, constants, backup (no `Database`/`Statement`); 26.11.1 exports both names. Inferred: code must use `DatabaseSync` to run on both, so tests on 26 and an app on 24 agree only if that name is used.

## What remains on the machine
- ~/Projekte/dm-bench-scratch/pinned-node/ (549M, q1..q4, incl. a 183M Node copy in q1/node_modules).
- pnpm store ~/Library/pnpm/store/v11 (12G, pre-existing, now holds the Node 24.24.0 download, 53 MB tarball) and cache ~/Library/Caches/pnpm (37G, pre-existing). Nothing installed machine-wide; no shell profile, brew or global change; ~/Library/pnpm/bin still empty.
- Doc copies in this folder.
