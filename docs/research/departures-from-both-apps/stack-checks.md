# Which decisions on the technology stack and the mechanical checks follow T3 Code, Orca, both or neither

Read in the clones under `references/` on 25 December 2026: T3 Code at commit `fa1b6d7f`, Orca at `bcf5e20a`. Neither app was started. Paths are relative to the app's clone. "Inferred" marks my own conclusions. This report classifies; it recommends nothing. A path under `docs/` or ending in `AGENTS.md` or `README.md` is a design note or written instruction; other paths are code or configuration.

## Progress

Entry numbers: D = departure (section 2), B = follows both (section 3), N = no decision to compare (section 4).

- ADR 0006 (Host written with Effect): done. D01 T3 only, D03 T3 only, D05 T3 only, D07 T3 only, D44 T3 only, D45 neither, D66 Orca only, B03 both
- ADR 0007 (web interface in an Electron Shell): done. B05, B07, B10 both; D40 T3 only (phone browser consequence)
- ADR 0009 (Phone App in React Native): done. D02 T3 only, D04 T3 only, D40 T3 only
- Issue 8 point 1 (TypeScript 7 strict, Node, pnpm): done. B01-B04 both, D05 T3 only, D66 Orca only
- Issue 8 point 2 (Effect 4.2.0): done. D01, D44 T3 only
- Issue 8 point 3 (React stack): done. B05, B06 both; D38 T3 only; D39 neither
- Issue 8 point 4 (client state code in Effect): done. D03 T3 only
- Issue 8 point 5 (Electron Shell): done. B07-B09 both; D05 T3 only
- Issue 8 point 6 (connection): done. D06, D08, D09 T3 only
- Issue 8 point 7 (ADR 0005 rules on top): done. N01
- Issue 8 point 8 (door for bots): done. N02
- Issue 8 point 9 (one build, browser): done. B09, B10 both
- Issue 8 point 10 (React Native): done. D02 T3 only
- Issue 8 point 11 (Phone App reuses client code): done. D04 T3 only
- Issue 8 point 12 (phone browser): done. D40 T3 only
- Issue 12 point 1 (Vite+): done. D24 T3 only, D59 neither, B11 both
- Issue 12 point 2 (tsrs + effect-tsgo): done. D22, D23 T3 only; D60 Orca only
- Issue 12 point 3 (second type-check line): done. D61 Orca only
- Issue 12 point 4 (Cloudflare preset): done. D10 neither
- Issue 12 point 5 (`any` banned three ways): done. D11 Orca only, D12 neither, D13 T3 only, D32 neither
- Issue 12 point 6 (security rules): done. D50, D51 neither; D52 T3 only; B12 both
- Issue 12 point 7 (complexity limits): done. D25, D26 neither
- Issue 12 point 8 (Effect rules): done. D21 T3 only
- Issue 12 point 9 (error or off; suppressions): done. D53, D54 T3 only; D55 neither
- Issue 12 point 10 (compiler options): done. B02 both; D14-D18 T3 only; D19, D20 Orca only
- Issue 12 point 11 (dependency-cruiser, exports, cycles): done. D27 neither, D28 T3 only, D29 Orca only
- Issue 12 point 12 (guard for missing typescript): done. D62 neither
- Issue 12 point 13 (Harness-name rule): done. D30 neither
- Issue 12 point 14 (banned words): done. D31 neither
- Issue 12 point 15 (oxfmt settings): done. D56 T3 only; D57, D58 neither
- Issue 12 point 16 (Vitest): done. B13, B14 both; D43 T3 only
- Issue 12 point 17 (component and end-to-end tests): done. D41 T3 only, D42 neither
- Issue 12 point 18 (pre-commit hook): done. B15, B16 both; D33 neither; D34 T3 only
- Issue 12 point 19 (commit-msg hook): done. D37 neither; N03, N04
- Issue 12 point 20 (`pnpm check`): done. D35 neither; N05
- Issue 12 point 21 (CI): done. B17 both; D36 T3 only; D64 Orca only; D37 neither
- Issue 12 point 22 (`main` unprotected): done. N06
- Issue 12 point 23 (knip): done. D46 T3 only
- Issue 12 point 24 (minimum release age): done. D63 Orca only; B18 both
- Issue 12 point 25 (Dependabot, secret scanning): done. D65 Orca only; B19 both; N07
- Issue 12 sections "Stricter than both apps" and "Left out until a /retro" (check): done. C05-C08, C10; D47 T3 only; D48, D49 neither; B12, B20 both

## 1. Count

93 entries.

- both: 20
- T3 Code only: 33
- Orca only: 10
- mix: 0
- neither, solved differently: 15
- neither, not in the apps: 8
- no decision to compare: 7

So 66 entries are departures.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision changed (my judgement, inferred). Words used: **Host** = DM Bench's server program; **Shell** = the desktop wrapper app; **Effect** = a TypeScript library that dictates how code is structured; **lint** = a program that reads code and reports mistakes; **type check** = checking that data types fit; **hook** = a script Git runs before a commit; **CI** = checks a server runs after you upload code.

"Apps differ" means following both is impossible; the last line then says what they have in common.

### D01. ADR 0006 and "The technology stack" (issue 8), point 2: the Host is written with Effect

- **DM Bench:** the Host is written with the Effect library. The recommendation was plain TypeScript.
- **T3 Code:** does the same. `pnpm-workspace.yaml:85`: "effect: 4.2.0". `apps/server/package.json:72`: `"effect": "catalog:",`.
- **Orca:** plain TypeScript with zod (a library that checks the shape of data). `package.json:262`: `"zod": "~4.6.7"`; no `effect` dependency (searched `package.json` and `from 'effect` in `src`).
- **Class:** T3 Code only.
- **What forced it:** Daniel's own choice, against the recommendation: "Daniel chose Effect." (issue 8, point 2). No words of his are recorded.
- **Following the apps would be:** they differ; both write the server in TypeScript on Node (inferred).

### D02. ADR 0009 and issue 8, point 10: the Phone App is a second interface in React Native

- **DM Bench:** the phone gets its own interface in React Native (a way to build phone apps with React).
- **T3 Code:** does this today. `apps/mobile/package.json:128`: `"react-native": "0.88.1",`. Its notes say it is moving away: `docs/internals/18_client-parity.md:9`: "**`apps/mobile-nitro`**, the Nitro UI client that will supersede `apps/mobile`." (Details in section 5.)
- **Orca:** React Native too (`mobile/package.json:73`: `"react-native": "0.88.2",`), but the session screen and files screen are a web page sent by the desktop: `mobile/app/h/[hostId]/session/[worktreeId].tsx:31`: "// The desktop serves the bundle. The web session scopes workspace calls to the execution host." That page is built from the phone app's own React Native code, not from the desktop interface: `config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs:63`: "const entryPoint = join(mobileDir, 'web-entry', 'index.tsx')" and `:319`: "'react-native': 'react-native-web',".
- **Class:** T3 Code only. Judgement call: Orca also writes a second interface in React Native; only the way two screens reach the phone differs. If "React Native" is the decision and delivery does not count, this is `both`.
- **What forced it:** Daniel's own choice, against the recommendation: "Daniel first left the question open and then chose React Native." (issue 8, point 10). ADR 0009 says he did it "following T3 Code and Orca" and had asked that "people notice no loss of performance on desktop or phone" (the record's wording of his request).
- **Following the apps would be:** a second phone interface written with React Native components (Orca shows two of its screens as a web page the desktop delivers) (inferred).

### D03. Issue 8, point 4 (also ADR 0006): the Client's connection and state code is written with Effect, apart from plain React components

- **DM Bench:** the code that talks to the Host and keeps state is Effect code, kept separate from the screen components.
- **T3 Code:** does this. `docs/internals/01_architecture.md:12`: "**Client runtime (`packages/client-runtime`).** Owns shared connection management and domain"; `packages/client-runtime/package.json:317`: `"effect": "catalog:",`. Its components are not Effect-free: 136 of 729 component files (non-test `.tsx`) import from `effect`, for example `apps/web/src/components/ThreadNotificationCoordinator.tsx:16`: `import * as Option from "effect/Option";`.
- **Orca:** plain TypeScript with a store library (zustand). `package.json:411`: `"zustand": "^5.1.0"`; no Effect.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0008 (Effect RPC). ADR 0006: "The Client's connection and state code is written with Effect too, because the connection is Effect RPC (ADR 0008)."
- **Following the apps would be:** they differ; both keep the code that calls the server in its own place, away from screen components (inferred).

### D04. Issue 8, point 11 (also ADR 0006 and 0009): the Phone App reuses the Client's connection and state code

- **DM Bench:** one copy of the connection and state code serves desktop and phone; every screen feature is built twice.
- **T3 Code:** does this. `docs/internals/18_client-parity.md:27`: "lives in `packages/client-runtime`, so a fix there reaches every client. `client-runtime` has no React: apps keep rendering, layout, React hooks and platform adapters, and their hooks call the shared logic." `apps/mobile/package.json:73`: `"@t3tools/client-runtime": "workspace:*",`.
- **Orca:** shares plain helper code, not the connection or state code. The phone imports from the desktop's `src/shared`, for example `mobile/src/bots/MobileNewBotSheet.tsx:15`: "import { isBotMascotId, mascotAvatar, randomMascotAvatar } from '../../../src/shared/bot-avatar'", but has its own connection layer (`mobile/src/transport/rpc/rpc-client-socket-session.ts:60`: "this.socket = receiveBinaryAsBase64(new WebSocket(options.endpoint))"), while the desktop keeps state in its own store.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006 and the React Native choice (ADR 0009).
- **Following the apps would be:** they differ; both share some non-screen code between desktop and phone (inferred).

### D05. Issue 8, points 1 and 5 (also ADR 0006): the Host is its own Node program, never uses Electron, and the Shell starts it as a separate process

- **DM Bench:** the Host is a separate process on Electron's built-in Node and imports nothing from Electron.
- **T3 Code:** does this. `apps/desktop/src/backend/DesktopBackendConfiguration.ts:588`: `ELECTRON_RUN_AS_NODE: "1",` (runs Electron as plain Node for the server child). No import of `electron` in `apps/server/src` or `packages/*/src` (searched).
- **Orca:** by default the host logic runs inside Electron's main process. `docs/ARCHITECTURE.md:54`: "Windows, menus, updates and other OS integration. By default it also hosts the runtime." A headless variant runs without Electron (`docs/ARCHITECTURE.md:58`), and CI forbids Electron imports in the runtime code (`config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs:3`: "any electron importer fails (baseline is zero).").
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0005 (the Host is its own program).
- **Following the apps would be:** they differ; both keep the core host code able to run without Electron (inferred).

### D06. Issue 8, point 6 (also ADR 0008): the connection speaks Effect RPC in its JSON format

- **DM Bench:** Client and Host talk with Effect RPC (Effect's ready-made way of calling server functions).
- **T3 Code:** does this. `apps/server/src/ws.ts:5261`: "}).pipe(Effect.provide(RpcSerialization.layerJson));" and `packages/contracts/src/rpc.ts:2798`: "export const WsRpcGroup = RpcGroup.make(".
- **Orca:** its own protocol, with message shapes checked by zod. `src/shared/rpc-contract/preflight/preflight-params.ts:1`: "import { z } from 'zod'".
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006 (ADR 0008: "The Host's methods are Effect code (ADR 0006), and Effect RPC already ships...").
- **Following the apps would be:** they differ; both use typed request messages over a WebSocket (a two-way network connection) (inferred).

### D07. ADR 0006: message shapes are declared once with Effect's Schema, checked on both sides; zod only where the Claude SDK asks

- **DM Bench:** one declaration per message shape, checked by sender and receiver.
- **T3 Code:** does this. Its `packages/contracts` is Effect Schema (`packages/contracts/package.json:19`: `"./baseSchemas": "./src/baseSchemas.ts",`). `zod` appears once as a server dependency (`apps/server/package.json:91`: `"zod": "^4.6.5"`) and no non-test source file imports it (searched `apps` and `packages`).
- **Orca:** zod. Shapes are declared in `src/shared/rpc-contract` and the phone checks answers (`mobile/src/transport/rpc/rpc-operation-result-reader.ts:21`: "const parsed = collectSalvageDrops(() => schema.safeParse(raw))").
- **Class:** T3 Code only. Orca has the same idea (declared shapes, checked) with another library.
- **What forced it:** an earlier decision: ADR 0006, the choice of Effect.
- **Following the apps would be:** they differ; both declare message shapes in one shared place and check incoming data (Orca not necessarily every message on both sides; not fully checked) (inferred).

### D08. Issue 8, point 6: one WebSocket per Client

- **DM Bench:** each Client has exactly one connection that carries everything.
- **T3 Code:** one WebSocket route carries all calls and streams. `apps/server/src/ws.ts:5183`: `"/ws",`; `packages/client-runtime/src/rpc/session.ts:613`: "RpcClient.makeProtocolSocket({".
- **Orca:** for directly paired computers it opens further sockets, one per live stream; only some hosts use "one link". `src/shared/remote-runtime/requests/remote-runtime-subscription-dial.ts:210`: "ws = new WebSocket(connection.endpoint, connectOptions)"; `src/shared/remote-runtime/control/remote-runtime-one-link.ts:37`: "// Test-only: direct hosts use one link too, so the paired suites run in both modes." and `:39`: "// Support's local off switch: every host keeps a socket per stream, as before one link."
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006 and Effect RPC (ADR 0008).
- **Following the apps would be:** they differ; both use WebSockets (inferred).

### D09. Issue 8, point 6 (also ADR 0008): large content such as images goes over plain HTTP on the same port

- **DM Bench:** images and other large things are fetched or uploaded by ordinary web requests, not through the WebSocket.
- **T3 Code:** does this. `apps/server/src/http.ts:838`: "export const layerAssetRoute = HttpRouter.add(" and `:920`: "export const layerAttachmentUploadRoute = HttpRouter.add(".
- **Orca:** uploads images in chunks over its RPC. `src/main/runtime/rpc/methods/clipboard/clipboard.ts:150`: "name: 'clipboard.appendImageUploadChunk',". The HTTP server on that port serves only the web client (`src/main/runtime/rpc/transports/websocket/ws-transport.ts:230`: "this.staticRoot ? createStaticWebClientHandler(this.staticRoot) : answerWithoutWebClient").
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond ADR 0008's sentence that HTTP carries large content.
- **Following the apps would be:** they differ; no shared rule (inferred).

### D10. "Mechanical checks" (issue 12), point 4: the lint base is Cloudflare's preset

- **DM Bench:** a ready-made bundle of lint rules (`@cloudflare/oxlint-config`, which builds on another bundle, `@nkzw/oxlint-config`); nothing is copied from the "anti-slop" project.
- **T3 Code:** no preset. Three rule groups as errors plus its own rules. `vite.config.ts:459-463`: "categories: {" ... `correctness`, `suspicious`, `perf`; `vite.config.ts:454`: `jsPlugins: ["./oxlint-plugin-t3code/index.ts", "@shadcn/lint"],`. Two of its own rules are adapted from a project called anti-slop: `oxlint-plugin-t3code/rules/require-error-cause.ts:1`: "// Adapted from anti-slop's `require-cause-when-narrowing` (https://github.com/K-Mistele/anti-slop, MIT)." (This is K-Mistele's anti-slop, not the Dillon Mulroy one the record names.)
- **Orca:** no preset. One group (`correctness`) plus rules set by hand. `.oxlintrc.json:4-6`: `"categories": {` `"correctness": "error"`.
- **Class:** neither, solved differently.
- **What forced it:** Daniel's own choice: "Daniel named anti-slop going in; its own README says to prefer the Cloudflare preset, and he took that."
- **Following the apps would be:** switch on oxlint's own rule groups and add chosen rules by hand, no outside preset (both do) (inferred).

**How I know which oxlint rules a "rule group" switches on:** oxlint sorts rules into groups. I installed oxlint 1.96.0 (the version in T3 Code's lockfile) and 1.97.0 (Orca's) in a temporary folder on this Mac and printed the rules that each app's group settings switch on (`--print-config`, 25 December 2026). T3 Code uses a special Effect build of oxlint; I assumed it groups the rules the same way.

### D11. Issue 12, point 5 (part): explicit `any` is banned by a lint rule

- **DM Bench:** writing `any` (the "no type check here" type) is an error.
- **T3 Code:** no rule. The rule is in no group T3 Code switches on (probe), and is not set by name. Only prose: `AGENTS.md:154`: "- Inferred types over annotations. `any` is the enemy."
- **Orca:** does it. `.oxlintrc.json:56`: `"typescript/no-explicit-any": ["error", { "ignoreRestArgs": true }],`.
- **Class:** Orca only.
- **What forced it:** Daniel's own starting list on issue 12: "rules: no implicit `any`, no explicit `any`, cognitive complexity, cyclomatic complexity, no `dangerouslySetInnerHTML` and similar security rules".
- **Following the apps would be:** they differ; no shared rule (inferred).

### D12. Issue 12, point 5 (part): `any` arriving from outside code is banned (the `no-unsafe-*` rules)

- **DM Bench:** five rules reject using a value of type `any` that came from elsewhere.
- **T3 Code:** those five (`no-unsafe-argument`, `-assignment`, `-call`, `-member-access`, `-return`) are in a group it does not switch on, and it does not name them (probe and search of `vite.config.ts`). It switches off a related one: `vite.config.ts:520`: `"typescript/no-unsafe-class-instance-assignment": "off",`.
- **Orca:** none of the five, by probe for the main config and by search of `config/oxlint-*.json`.
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded beyond the preset choice (point 4).
- **Following the apps would be:** no `no-unsafe-*` rules (inferred).

### D13. Issue 12, point 5 (part): implicit `any` is banned by the compiler's `strict`

- **DM Bench:** a value the compiler cannot type may not silently become `any`.
- **T3 Code:** does this: `tsconfig.base.json:13`: `"strict": true,` with no opt-out.
- **Orca:** switches it off for the desktop app. Its desktop configs extend `@electron-toolkit/tsconfig` (`config/tsconfig.node.json:2`: `"extends": "@electron-toolkit/tsconfig/tsconfig.node.json",`), and that package's version 2.0.0 sets `"strict": true` together with `"noImplicitAny": false` (https://unpkg.com/@electron-toolkit/tsconfig@2.0.0/tsconfig.json, fetched 25 December 2026). No desktop config turns it back on (searched every `tsconfig*.json`; only `mobile/tsconfig.test.node.json:5` sets it to true).
- **Class:** T3 Code only.
- **What forced it:** Daniel's own starting list, quoted in D11.
- **Following the apps would be:** they differ; both switch on `strict` (inferred).

### D14. Issue 12, point 10 (part): `noUncheckedIndexedAccess` (reading a list item may give "nothing", and you must handle that)

- **DM Bench:** on.
- **T3 Code:** on. `tsconfig.base.json:14`: `"noUncheckedIndexedAccess": true,`.
- **Orca:** not on in the desktop app (neither its configs nor the base they extend, see D13). On only in its separate cloud code: `cloud/tsconfig.base.json:11`: `"noUncheckedIndexedAccess": true,`.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded. The reason given: "They are set now because each is free on an empty repo and a cleanup across all code later."
- **Following the apps would be:** they differ on the desktop app (inferred).

### D15. Issue 12, point 10 (part): `exactOptionalPropertyTypes` ("may be missing" is not the same as "set to nothing")

- **DM Bench:** on.
- **T3 Code:** on. `tsconfig.base.json:15`: `"exactOptionalPropertyTypes": true,`.
- **Orca:** set nowhere in any tsconfig (searched).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded; same reason as D14.
- **Following the apps would be:** they differ (inferred).

### D16. Issue 12, point 10 (part): `verbatimModuleSyntax` (imports of types must be marked as such)

- **DM Bench:** on.
- **T3 Code:** on in the base, off for the web app and the terminal package. `tsconfig.base.json:12`: `"verbatimModuleSyntax": true,`; `apps/web/tsconfig.json:7`: `"verbatimModuleSyntax": false,`.
- **Orca:** set nowhere in its tsconfigs (searched). Its lint does require marked type imports: `.oxlintrc.json:55`: `"typescript/consistent-type-imports": "error",`.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded; same reason as D14.
- **Following the apps would be:** they differ (inferred).

### D17. Issue 12, point 10 (part): `noImplicitOverride` (replacing an inherited method must be written out)

- **DM Bench:** on.
- **T3 Code:** on. `tsconfig.base.json:16`: `"noImplicitOverride": true,`.
- **Orca:** set nowhere (searched).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded; same reason as D14.
- **Following the apps would be:** they differ (inferred).

### D18. Issue 12, point 10 (part): `erasableSyntaxOnly` (only TypeScript that can be deleted to leave plain JavaScript)

- **DM Bench:** on.
- **T3 Code:** on in the base, off for the web app, the second phone app and two other packages. `tsconfig.base.json:11`: `"erasableSyntaxOnly": true,`; `apps/web/tsconfig.json:6`: `"erasableSyntaxOnly": false,`.
- **Orca:** set nowhere (searched).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded; same reason as D14.
- **Following the apps would be:** they differ (inferred).

### D19. Issue 12, point 10 (part): `noFallthroughCasesInSwitch` (one `switch` case may not run into the next)

- **DM Bench:** on, as a compiler setting.
- **T3 Code:** not in its own tsconfigs (searched outside the vendored `.repos` folder), and the lint rule `no-fallthrough` is in a group it does not switch on (probe).
- **Orca:** same effect by lint rule, not by compiler setting: `.oxlintrc.json:8`: `"no-fallthrough": "error",`.
- **Class:** Orca only (by another mechanism).
- **What forced it:** nothing recorded; same reason as D14. (The preset of point 4 also contains `no-fallthrough`.)
- **Following the apps would be:** they differ (inferred).

### D20. Issue 12, point 10 (part): `isolatedModules` (each file must be compilable on its own)

- **DM Bench:** on.
- **T3 Code:** not set in its own tsconfigs (searched). `verbatimModuleSyntax` covers part of the same ground (inferred).
- **Orca:** on, through the base config its desktop app extends: `"isolatedModules": true` (URL in D13); also `cloud/tsconfig.base.json:7`: `"isolatedModules": true,`.
- **Class:** Orca only.
- **What forced it:** nothing recorded; same reason as D14.
- **Following the apps would be:** they differ (inferred).

### D21. Issue 12, point 8: Effect's own lint rules start at the `strict` preset, with exceptions for screen components and tests

- **DM Bench:** every rule of `@effect/tsgo`'s `strict` preset is an error; five rules about `console`, `Date`, `fetch`, random numbers and timers are off for React components; `unstable-api-usage` is off in tests.
- **T3 Code:** turns Effect rules on as errors from its own list, not a preset: `vite.config.ts:122`: "// Every Effect diagnostic is listed: an unlisted one runs at its upstream default." It turns the same five off for the web and phone folders (`vite.config.ts:596-600`, first of them: `"effecttsgo/global-console": "off",`) and `unstable-api-usage` off everywhere (`:278`). Compared with the `strict` preset of version 0.80.0 (downloaded from npm), T3 Code turns off 6 of its 103 rules (`experimental-api-usage`, `lazy-effect`, `return-effect-in-gen`, `schema-class-missing-brand`, `schema-number`, `unstable-api-usage`) and turns on 29 rules outside it. T3 Code runs an older `@effect/tsgo` (0.76.2).
- **Orca:** nothing; no Effect.
- **Class:** T3 Code only (with its own rule list).
- **What forced it:** an earlier decision: ADR 0006 (Effect). Nothing recorded for the choice of `strict`.
- **Following the apps would be:** they differ (inferred).

### D22. Issue 12, point 2 (part): Effect's checks run in the same pass as the type check (`effect-tsgo vp check`)

- **DM Bench:** one command reports type errors and Effect errors.
- **T3 Code:** does this. `package.json:32`: `"check": "vp run --filter @t3tools/marketing typecheck && effect-tsgo vp check",`.
- **Orca:** nothing; no Effect.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006.
- **Following the apps would be:** they differ (inferred).

### D23. Issue 12, point 2 (part): types are checked with `tsrs` (a rewrite of the TypeScript compiler in Rust)

- **DM Bench:** `tsrs` does the type checking.
- **T3 Code:** does this. `vite.config.ts:973`: `typeCheck: true,` (type errors come out of its Effect build of the linter) and `.vscode/tsdk/tsgo:3`: "# directly: through the effect-tsgo Node launcher, the LSP's stdin read intermittently fails (EAGAIN)." with line 2 naming "Effect's patched tsrs".
- **Orca:** by default another checker, Bun's. `config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs:171-172`: "if (compiler === 'auto') {" "compiler = 'bun'". `tsrs` is an option (`package.json:401`: `"tsrs": "7.1.0",`).
- **Class:** T3 Code only.
- **What forced it:** Daniel's own starting list on issue 12: "tsrs, which he described as Oxc's replacement for tsgo, for type checking".
- **Following the apps would be:** they differ; both check TypeScript 7 (inferred).

### D24. Issue 12, point 1 (part): Vite+ is the one toolchain, pinned exactly

- **DM Bench:** one tool (Vite+) runs the linter, formatter, type checker and tests, at an exact version.
- **T3 Code:** does this. `pnpm-workspace.yaml:102`: "vite-plus: 1.9.0"; `package.json:52`: `"fmt": "vp fmt",`.
- **Orca:** wires the tools by hand with version ranges. `package.json:362-363`: `"oxfmt": "^0.82.0",` `"oxlint": "^1.97.0",`; `package.json:352`: `"lint-staged": "^16.4.0",`.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both use oxlint, oxfmt and Vitest underneath (inferred).

### D25. Issue 12, point 7 (part): cognitive complexity limit of 15 (how hard one function is to follow)

- **DM Bench:** a function over 15 fails.
- **T3 Code:** no complexity limit. Searched `vite.config.ts`, its own rule plugin and `package.json` for `complexity` and `cognitive`; in the probe, `eslint/complexity` is in a group it does not switch on.
- **Orca:** none either (same search over its lint configs). It limits file length instead (see D47).
- **Class:** neither, not in the apps.
- **What forced it:** Daniel's own starting list (quoted in D11). The session recommended this limit too. The number is the tool's default, "the standards" in his words.
- **Following the apps would be:** no complexity limit (inferred).

### D26. Issue 12, point 7 (part): cyclomatic complexity limit of 20 (how many paths through one function)

- **DM Bench:** a function over 20 fails; a whole `switch` counts once.
- **T3 Code:** none (as D25).
- **Orca:** none (as D25).
- **Class:** neither, not in the apps.
- **What forced it:** Daniel's own choice against the recommendation: "The recommendation was cognitive only, because plain cyclomatic fails a flat `switch`; Daniel chose both". He also overruled a second recommendation to set it at 15.
- **Following the apps would be:** no complexity limit (inferred).

### D27. Issue 12, point 11 (part): dependency-cruiser (a separate import-checking tool) checks the Module rules; no lint import rules for them

- **DM Bench:** a tool that follows every import checks who may import whom; the linter gets no such rules at the start.
- **T3 Code:** lint import rules per folder. `vite.config.ts:721`: override block for `packages/source-control-*/src/shared` using `eslint/no-restricted-imports` (the base list is at `:48-84`, for example `:63`: `"Import from an explicit @t3tools/contracts/* subpath. The package has no root export: a barrel loads every schema.",`). No dependency-cruiser in any `package.json` (searched).
- **Orca:** lint import rules plus its own script. `.oxlintrc.json:67`: `"no-restricted-imports": [`, and `config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs:3`: "// esbuild reachability catches cross-file edges lint cannot; any electron importer fails (baseline is zero)." No dependency-cruiser.
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision for the rules (ADR 0010: "The import rules are checked mechanically on every commit."). Nothing recorded for the choice of tool.
- **Following the apps would be:** `no-restricted-imports` rules in the linter (both do) (inferred).

### D28. Issue 12, point 11 (part): packages have no "root export", so only listed entry points can be imported

- **DM Bench:** `exports` without a root entry in each package.
- **T3 Code:** mostly does this: `contracts`, `client-runtime` and `shared` have no `"."` entry (`vite.config.ts:63`, quoted in D27). Two of 36 packages do have one: `packages/audio-cpp/package.json:6` and `packages/tailscale/package.json:6`: `".": "./src/index.ts"`.
- **Orca:** its one inner package has a root export: `src/packages/process-host/package.json:13`: `".": {`.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: issue 9's rule "A package is imported only through its listed entry points."
- **Following the apps would be:** they differ; both list entry points in `exports` (inferred).

### D29. Issue 12, point 11 (part): import cycles are forbidden

- **DM Bench:** no two files or packages may import each other in a circle.
- **T3 Code:** only cycles between built web chunks. `apps/web/vite.config.ts:264`: "this.error(`Chunk import cycle: ${[...path.slice(start), fileName].join(\" -> \")}`);".
- **Orca:** forbids file cycles in CI, type-only ones excepted. `config/oxlint-code-quality-native-plugins.json:17`: `"import/no-cycle": ["warn", { "ignoreTypes": true }],`, run with `--deny-warnings` (`.github/workflows/pr.yml:473`), so a warning fails.
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ (inferred).

### D30. Issue 12, point 13 (also ADR 0010): a lint rule of our own fails a Harness's name outside its adapter

- **DM Bench:** a check reads names, strings, screen text and import paths and fails on a Harness name outside that Harness's package.
- **T3 Code:** the same aim in writing only: `docs/internals/01_architecture.md:20`: "adapter. Orchestration and clients read capabilities, never provider names. See". Its own rules live in a workspace package (`oxlint-plugin-t3code`), but none bans provider names (searched its rule list).
- **Orca:** one narrow rule for two Claude strings: `config/ast-grep/rules/claude-chat-entrypoint.yml` regex `'(?i)^(CLAUDE_CODE_ENTRYPOINT|sdk-cli)$'`.
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: ADR 0010: "A check fails when a Harness's name appears in code outside its Harness Adapter's package", making ADR 0003 mechanical.
- **Following the apps would be:** no general name check (inferred).

### D31. Issue 12, point 14: `claude`, `codex`, `antigravity` and `copilot` are banned from the first commit, `pi` later

- **DM Bench:** this word list.
- **T3 Code:** no word list (as D30).
- **Orca:** no word list (as D30).
- **Class:** neither, not in the apps.
- **What forced it:** an earlier decision: ADR 0010 (as D30).
- **Following the apps would be:** nothing to ban (inferred).

### D32. Issue 12, point 5 (part): the `any` rules are switched off in test files and JavaScript files

- **DM Bench:** the preset turns explicit `any` and three `no-unsafe-*` rules off in tests, and all five `no-unsafe-*` in JavaScript files. The record says these exceptions were not put to Daniel.
- **T3 Code:** has no `any` ban to make exceptions from (D11, D12).
- **Orca:** its explicit-`any` ban has no test exception (the only entry is `.oxlintrc.json:56`; no override names the rule).
- **Class:** neither, not in the apps. (In tests T3 Code allows `any` and Orca forbids it.)
- **What forced it:** nothing recorded: they come with the preset (`references/snapshots/2026-12-25/mechanical-checks/lint-pages/cloudflare-oxlint-config-index.js:26-46` in the DM Bench checkout).
- **Following the apps would be:** they differ on `any` in tests (inferred).

### D33. Issue 12, point 18 (part): the pre-commit hook runs its checks over the whole repo

- **DM Bench:** before each commit, lint with types, the second type-check line, the import rules and the Harness-name rule run on everything, not only on the changed files. (Moving to changed files is left to a later `/retro`.)
- **T3 Code:** staged (about-to-be-committed) files only. `vite.config.ts:396`: `"*": ["vp fmt --no-error-on-unmatched-pattern", "node scripts/lint-staged.ts"],`.
- **Orca:** staged files only. `.husky/pre-commit:2`: "lint-staged --quiet".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The probe showed why: "with staged files only, a commit that broke two other packages' types went through".
- **Following the apps would be:** format and lint only the staged files before a commit; whole-repo checks in CI (inferred).

### D34. Issue 12, point 18 (part): the hook's lint includes type errors and Effect rules

- **DM Bench:** yes.
- **T3 Code:** does this for staged files: `scripts/lint-staged.ts` runs `effect-tsgo vp lint` on them (lines 11-21) and the config it reads has `typeCheck: true` (`vite.config.ts:973`). That type errors then stop the commit is inferred, not run.
- **Orca:** its hook runs no type check: `package.json:428`: `"oxlint --no-error-on-unmatched-pattern",` (no `--type-aware`), no typecheck command among lines 427-436. No Effect.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006 for the Effect rules; nothing recorded for types in the hook.
- **Following the apps would be:** they differ; both lint staged files (inferred).

### D35. Issue 12, point 20: `pnpm check` runs everything, tests and knip included

- **DM Bench:** one command runs all checks and all tests; `AGENTS.md` tells agents to run it before reporting done.
- **T3 Code:** `check` is formatting, lint and types only (`package.json:32`, quoted in D22). Agents are told not to run everything: `AGENTS.md:81`: "- Before you push, run `vp run check:changed`. **Do not run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite."
- **Orca:** no run-everything command; agents check what changed. `AGENTS.md:10`: "- While iterating, run only what you touched: `pnpm test <file> --maxWorkers=2`, `pnpm tc:node|tc:web|tc:cli`, `oxlint`/`oxfmt` on your files. Never run the full suite or tests for code you didn't change. That's CI's job ([details](.github/CONTRIBUTING.md#targeting-local-tests))."
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** agents run a changed-files check before pushing and leave the full suite to CI (inferred).

### D36. Issue 12, point 21 (part): CI runs the full checks on every push, not only on pull requests

- **DM Bench:** every push and every pull request gets the full set.
- **T3 Code:** pull requests and pushes to `main`, skipping jobs the change cannot affect. `.github/workflows/ci.yml:3-7`: "on:" "pull_request:" "push:" "branches:" "- main".
- **Orca:** the full set on pull requests only (`.github/workflows/pr.yml:5`: "pull_request:"); a push to `main` only lints the changed files (`.github/workflows/main-push-lint.yml:1-2`: "name: Main push lint").
- **Class:** T3 Code only. (Judgement call: T3 Code covers `main` but not other branches without a pull request.)
- **What forced it:** nothing recorded.
- **Following the apps would be:** full checks on pull requests (both); they differ on pushes to `main` (inferred).

### D37. Issue 12, points 19 and 21: a `commit-msg` hook and CI reject a commit message that names no ticket

- **DM Bench:** a message needs `#<number>` or `No ticket: <why>`.
- **T3 Code:** only a pre-commit hook exists (`.vite-hooks/` holds one file, `pre-commit`); no commit-message check found in config or workflows (searched `commitlint`, `commit-msg`).
- **Orca:** only a pre-commit hook (`.husky/pre-commit`). It ties work to issues in the pull request text: `.github/PULL_REQUEST_TEMPLATE.md:19`: "_If you do not have one and are an outside contributor, your PR **will** be ignored. Refs is not sufficient. Link an actual issue_".
- **Class:** neither, solved differently.
- **What forced it:** Daniel's own choice: "Daniel added this himself: agents are to be forced to make clear which ticket a commit belongs to."
- **Following the apps would be:** no commit-message check (inferred).

### D38. Issue 8, point 3 (part): shadcn/ui components on Base UI

- **DM Bench:** shadcn/ui (copy-in React components) built on the Base UI library.
- **T3 Code:** does this. `apps/web/components.json:3`: `"style": "base-mira",`; `apps/web/package.json:16`: `"@base-ui/react": "^1.9.0",`.
- **Orca:** shadcn/ui on Radix, another base library. `package.json:373`: `"radix-ui": "^1.6.7",`; `src/renderer/src/components/ui/dialog.tsx:7`: "import * as DialogPrimitive from 'radix-ui/dialog'".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** shadcn/ui; the base library differs (inferred).

### D39. Issue 8, point 3 (part): chat components come from shadcn's own "AI Elements"

- **DM Bench:** ready-made chat parts (message, message scroller, code block) copied from shadcn.
- **T3 Code:** its own chat components; no AI Elements found (searched `apps/web` for `ai-elements`, `AI Elements`, `message-scroller`). For the long list it uses `apps/web/package.json:32`: `"@legendapp/list": "catalog:",`.
- **Orca:** its own chat components; no AI Elements in the source (the words appear only in a bug note and in search tests). `package.json:284`: `"@tanstack/react-virtual": "^3.14.34",`.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** write the chat components yourselves (both did) (inferred).

### D40. Issue 8, point 12 (also ADR 0007 and 0009): a browser on a phone gets the web interface, which must work on a narrow touch screen

- **DM Bench:** the phone browser is a supported screen.
- **T3 Code:** does this. `docs/user/remote-access.md:3`: "Drive T3 Code from your phone, browser (`app.t3.codes`), or another desktop app while your agents run on a host computer or server." `apps/web/src/components/chat/ChatComposer.tsx:1457`: `const isMobileViewport = useMediaQuery("max-sm");`.
- **Orca:** has a web client that is the desktop interface (`docs/ARCHITECTURE.md:60`) with a few touch and narrow-screen adjustments (`src/renderer/src/components/native-chat/media/notes/NativeChatMediaViewer.tsx:177`: "const phone = window.matchMedia('(pointer: coarse)').matches"); I found no statement that a phone browser is supported. Its phones use the app.
- **Class:** T3 Code only. Judgement call.
- **What forced it:** an earlier decision: ADR 0007 (one web build for every browser).
- **Following the apps would be:** they differ; both serve a web interface to browsers (inferred).

### D41. Issue 12, point 17 (part): component tests run in a real browser (Vitest Browser Mode with Playwright), added with the first test that needs a page

- **DM Bench:** that tool, later.
- **T3 Code:** does this. `apps/web/vite.config.ts:175`: `provider: playwright(),`.
- **Orca:** a simulated page (happy-dom) instead of a browser. `src/renderer/src/components/ui/dialog.test.tsx:1`: "// @vitest-environment happy-dom".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both have component tests (inferred).

### D42. Issue 12, point 17 (part): no end-to-end test of the Electron app at the start

- **DM Bench:** no test that starts the real app.
- **T3 Code:** CI starts the built desktop app. `.github/workflows/ci.yml:295`: `started desktop-launch "Open the seeded thread in the built desktop app"`.
- **Orca:** Playwright tests drive Electron (`package.json:204`: `"test:e2e": "pnpm run ensure:electron-runtime && npx playwright test ...`), advisory in CI (`.github/workflows/pr.yml:1454`: "# Keep E2E advisory while main’s scheduled suite is red").
- **Class:** neither, solved differently. (Both apps are far past their start.)
- **What forced it:** nothing recorded.
- **Following the apps would be:** have some test that launches the desktop app (inferred).

### D43. Issue 12, point 16 (part): `@effect/vitest` pinned at 4.2.0 for Host tests

- **DM Bench:** the Effect test helper, exact version.
- **T3 Code:** does this (with its own patch). `pnpm-workspace.yaml:61`: `"@effect/vitest": 4.2.0`.
- **Orca:** nothing; no Effect.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006; the record adds that 4.2.2 "needs Effect 4.2.2".
- **Following the apps would be:** they differ (inferred).

### D44. ADR 0006 and issue 8, point 2: Effect is pinned at exactly 4.2.0

- **DM Bench:** that exact version.
- **T3 Code:** the same. `pnpm-workspace.yaml:85`: "effect: 4.2.0".
- **Orca:** no Effect.
- **Class:** T3 Code only.
- **What forced it:** follows Daniel's Effect choice (D01); the version is "the version T3 Code runs".
- **Following the apps would be:** nothing shared (inferred).

### D45. ADR 0006: Effect 4.2.0 is run as published, without patches

- **DM Bench:** no changes to the library's files.
- **T3 Code:** patches it. `pnpm-workspace.yaml:327`: "effect@4.2.0: patches/effect@4.2.0.patch" (also `@effect/vitest` at `:279` and `@effect/platform-node-shared` at `:315`).
- **Orca:** no Effect.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** nothing shared (inferred).

### D46. Issue 12, point 23: knip (finds unused code and packages) is in

- **DM Bench:** knip runs in `pnpm check` and CI.
- **T3 Code:** does this. `.github/workflows/ci.yml:105`: "run: vp run knip:check".
- **Orca:** configured but no workflow or hook calls it. `package.json:29`: `"audit:dead-code": "node config/scripts/dependency-security/audit-tools/run-audit-tool.mjs knip --config config/knip.json",` (searched `.github` and `.husky` for `audit:dead-code`: nothing).
- **Class:** T3 Code only.
- **What forced it:** Daniel's own choice against the recommendation: "The recommendation was to leave it out at the start; Daniel chose to have it."
- **Following the apps would be:** they differ; both have knip set up (inferred).

### D47. Issue 12, "Left out until a /retro": no file-length limit

- **DM Bench:** none.
- **T3 Code:** none (searched its lint config and plugin for `max-lines`).
- **Orca:** has one. `.oxlintrc.json:534`: `"max-lines": ["error", { "max": 300, "skipBlankLines": true, "skipComments": true }]` (400 for `.tsx`, 800 for tests).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded (Daniel's general bar: "sane high-signal preset").
- **Following the apps would be:** they differ (inferred).

### D48. Issue 12, "Left out": no size budgets

- **DM Bench:** nothing limits how big the built app may grow.
- **T3 Code:** has one. `apps/web/scripts/verify-eager-chunks.ts:14`: "const maxEagerChunks = 24;".
- **Orca:** has one. `config/build-plugins/main-chunk-budget.json:2`: `"maxUnpackedMainChunks": 37`.
- **Class:** neither, solved differently (both have budgets; leaving them out follows neither).
- **What forced it:** nothing recorded.
- **Following the apps would be:** some size budget on the built app (inferred).

### D49. Issue 12, "Left out": no rules on test quality

- **DM Bench:** none.
- **T3 Code:** has them. `vite.config.ts:546-547`: `"t3code/no-real-time-wait-in-tests": "error",` `"t3code/no-test-in-loop": "error",`.
- **Orca:** has them. `config/ast-grep/rules/flaky-tests/` (seven rule files, for example `test-no-real-time-wait.yml`), ratcheted by `config/scripts/static-analysis/ratchets/test-quality/check-flaky-test-pattern-ratchet.mjs:11`: "// Count each flaky-test rule per file so fixing one pattern cannot pay for adding another."
- **Class:** neither, solved differently (both have them).
- **What forced it:** nothing recorded.
- **Following the apps would be:** lint rules against flaky tests, such as no real-time waiting (inferred).

### D50. Issue 12, point 6 (part): `react/no-danger` (no inserting raw HTML)

- **DM Bench:** the rule is on.
- **T3 Code:** no rule (not named; its group is not switched on, probe). It inserts raw HTML in places and cleans it with DOMPurify (`apps/web/src/components/chat/MermaidDiagram.tsx:1`: `import DOMPurify from "dompurify";`).
- **Orca:** no rule (`.oxlintrc.json:14` has only `"react/no-danger-with-children"`). Same approach: `src/renderer/src/components/native-chat/markdown/code/NativeChatHtmlPreview.tsx:2`: "import DOMPurify from 'dompurify'".
- **Class:** neither, solved differently.
- **What forced it:** Daniel's own starting list: "no `dangerouslySetInnerHTML` and similar security rules".
- **Following the apps would be:** no ban; clean HTML before inserting it (inferred).

### D51. Issue 12, point 6 (part): `no-new-func` and `no-script-url` (no building code from text, no `javascript:` links)

- **DM Bench:** both on.
- **T3 Code:** neither rule is named or in a switched-on group (probe). It does catch `javascript:` links written in React markup (`react/jsx-no-script-url`, from its `suspicious` group).
- **Orca:** neither rule is named or switched on (probe and search).
- **Class:** neither, not in the apps.
- **What forced it:** Daniel's own starting list (as D50).
- **Following the apps would be:** no such rules (inferred).

### D52. Issue 12, point 6 (part): `react/iframe-missing-sandbox` and `unicorn/require-post-message-target-origin`

- **DM Bench:** both on (embedded frames must be restricted; messages between windows must name the receiver).
- **T3 Code:** both on, through its `suspicious` group (`vite.config.ts:461`); probe output lists both as errors. The config does not name them.
- **Orca:** neither is switched on (probe).
- **Class:** T3 Code only.
- **What forced it:** Daniel's own starting list (as D50).
- **Following the apps would be:** they differ (inferred).

### D53. Issue 12, point 9 (part): every rule is an error or off

- **DM Bench:** no warnings.
- **T3 Code:** does this. `vite.config.ts:458`: "// A rule is an error or it is off: warnings fail nothing, so nobody fixes them."
- **Orca:** uses warnings too. `.oxlintrc.json:49`: `"react-hooks/exhaustive-deps": "warn",` and `:59`: `"typescript/no-unsafe-function-type": "warn",`.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ (inferred).

### D54. Issue 12, point 9 (part): a switch-off comment that switches off nothing is an error

- **DM Bench:** yes.
- **T3 Code:** does this. `vite.config.ts:971`: `reportUnusedDisableDirectives: "error",`.
- **Orca:** only on added lines of a change, through its changed-lines gate (`config/scripts/preflight/changed-checks/check-changed-code-quality.mjs:32`: "args: ['--report-unused-disable-directives-severity', 'warn']", and warnings count there). Its main lint run does not set it.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ (inferred).

### D55. Issue 12, point 9 (part): each switch-off comment gives its reason, by a line in `AGENTS.md`, not by a rule

- **DM Bench:** a written instruction for now.
- **T3 Code:** enforces it with a rule. `vite.config.ts:559`: `"t3code/require-suppression-reason": "error",`.
- **Orca:** enforces it for one rule (type casts) on added lines: `config/scripts/preflight/changed-checks/check-changed-code-quality.mjs:522`: "!text.includes('SAFETY:') &&".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. It "becomes a rule through `/retro` if agents ignore it".
- **Following the apps would be:** a mechanical check that asks for the reason (both, to different extents) (inferred).

### D56. Issue 12, point 15 (part): the formatter (oxfmt) with its default style

- **DM Bench:** no style settings.
- **T3 Code:** does this: no quote, semicolon or width option in `vite.config.ts:398-442` (one override for translation files).
- **Orca:** its own style. `.oxfmtrc.json:3-6`: `"singleQuote": true,` `"semi": false,` `"printWidth": 100,` `"trailingComma": "none",`.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both use oxfmt (inferred).

### D57. Issue 12, point 15 (part): import sorting and Tailwind class sorting are switched on

- **DM Bench:** the formatter also sorts imports and styling class names.
- **T3 Code:** neither: its `fmt` block sorts only `package.json` (`vite.config.ts:425`: `sortPackageJson: {},`).
- **Orca:** neither: `.oxfmtrc.json` has no sorting option (whole file read).
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded.
- **Following the apps would be:** no sorting (inferred).

### D58. Issue 12, point 15 (part): Markdown is left unformatted

- **DM Bench:** the formatter skips `.md` files.
- **T3 Code:** formats Markdown; it excludes only single files, such as `vite.config.ts:403`: `".macroscope/ignore.md",`.
- **Orca:** formats Markdown; `package.json:434-435` runs `oxfmt --write` on staged `md` files.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** format Markdown too (inferred).

### D59. Issue 12, point 1 (part): the global `vp` installer (which manages Node and pnpm) is not used

- **DM Bench:** Vite+ lives only inside the project.
- **T3 Code:** uses it. `docs/operations/00_development.md:5`: "Install [Vite+](https://viteplus.dev/guide/) (`vp` provides the pinned Node version from `package.json`):".
- **Orca:** has no Vite+; Node and pnpm are declared in `package.json:439-441` (`"node": "24"`, `"packageManager": "pnpm@12.18.0+..."`).
- **Class:** neither, solved differently. (Using Vite+ without its installer is in neither app.)
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ (inferred).

### D60. Issue 12, point 2 (part): Microsoft's `tsc` is the fallback if `tsrs` gives trouble

- **DM Bench:** switch back to the official checker.
- **T3 Code:** no such fallback found; its root `package.json` declares no `typescript`.
- **Orca:** keeps it as an option: `config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs:140`: "const NATIVE_COMPILER_HINT = 'pass --compiler=native'", where `:80` takes `bin.tsc` from the `typescript` package.
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ (inferred).

### D61. Issue 12, point 3: a second type check covers the files lint ignores

- **DM Bench:** a separate `tsrs --noEmit` run.
- **T3 Code:** its `check` command has no second pass (`package.json:32`). One package has its own `typecheck` script (`packages/terminal-ghostty/package.json:16`), which I found no caller for in `ci.yml` or `check`.
- **Orca:** type-checks by project, independent of what lint ignores: `config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs:22-27` lists the projects, run in CI (`.github/workflows/pr.yml:531`).
- **Class:** Orca only.
- **What forced it:** nothing recorded. The probe showed "a type error in a file lint ignores passed `vp check`".
- **Following the apps would be:** they differ (inferred).

### D62. Issue 12, point 12: the check must fail when dependency-cruiser's compiler is missing

- **DM Bench:** a guard, still to be built.
- **T3 Code:** has no dependency-cruiser.
- **Orca:** has none either. (Its own boundary script does fail if a listed folder is missing.)
- **Class:** neither, not in the apps. It follows from D27.
- **What forced it:** an earlier decision: issue 12, point 11; the probe showed that the tool otherwise "cruised 0 modules and exited green".
- **Following the apps would be:** no dependency-cruiser, so no guard (inferred).

### D63. Issue 12, point 24: pnpm refuses package versions younger than three days

- **DM Bench:** `minimumReleaseAge: 4320` (minutes), on trial.
- **T3 Code:** no setting of its own, so pnpm's built-in one day applies to it: `package.json:79` is `pnpm@12.26.0`, and pnpm's docs give "Default: 1440" (https://pnpm.io/settings/dependency-resolution, fetched 25 December 2026). The default is softer: with no setting of your own, pnpm may fall back to a younger version. T3 Code keeps an exception list (`pnpm-workspace.yaml:389`: "minimumReleaseAgeExclude:").
- **Orca:** three days. `pnpm-workspace.yaml:11`: "minimumReleaseAge: 4320".
- **Class:** Orca only. (Both have some minimum age; only Orca's is three days.)
- **What forced it:** Daniel's answer to a proposal: "let's try".
- **Following the apps would be:** a minimum package age with an exception list; the length differs (inferred).

### D64. Issue 12, point 21 (part): CI runs on GitHub's own Linux runner

- **DM Bench:** GitHub's machines.
- **T3 Code:** another company's runners. `.github/workflows/ci.yml:67`: "runs-on: blacksmith-8vcpu-ubuntu-2404".
- **Orca:** GitHub's. `.github/workflows/pr.yml:42`: "runs-on: ubuntu-24.04-arm".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** Linux runners (both); the provider differs (inferred).

### D65. Issue 12, point 25 (part): Dependabot alerts are on (GitHub warns about vulnerable packages)

- **DM Bench:** on.
- **T3 Code:** cannot be read: it is a repository setting on GitHub, and no file in the clone mentions it.
- **Orca:** evidently on: `.github/workflows/mobile-android-dependency-submission.yml:5`: "# the resolved Gradle graph via the Dependency Submission API enables Dependabot alerts for them."
- **Class:** Orca only. **Unsure:** it is `both` if T3 Code's repository has alerts on; only its owners' settings page would settle it.
- **What forced it:** Daniel's own request: "switched on for the repo on 25 December 2026 at Daniel's request".
- **Following the apps would be:** alerts on, at least as Orca does (inferred).

### D66. Issue 8, point 1 (part, also ADR 0006): the Host's Node version is the one Electron ships

- **DM Bench:** Node 24.24.0, as in Electron 45.8.2, for running and developing.
- **T3 Code:** in the desktop app the server runs on Electron's Node (D05), but development and CI use a different one: `package.json:77`: `"node": "26.15.1"`. Its Electron is 44.13.3 (`apps/desktop/package.json:25`), which ships Node 24.24.0 (https://releases.electronjs.org/releases.json, fetched 25 December 2026).
- **Orca:** stays on Electron's major line: `package.json:439`: `"node": "24"` with `package.json:333`: `"electron": "45.8.0",`. Its headless server has its own pin: `src/shared/node-runtime/node-runtime-pin.ts:58`: "version: '24.22.3',".
- **Class:** Orca only. Judgement call: in the shipped desktop apps both run the server on Electron's Node, which would make it `both`; it is settled by whether the point covers the Node used to develop.
- **What forced it:** an earlier decision: ADR 0007 (Electron).
- **Following the apps would be:** in the desktop app, run the Host on Electron's Node (inferred).

## 3. Follows both apps

In the order of the record. "T3" = T3 Code.

**Issue 8 and ADRs 0006, 0007**

- **B01. Point 1: TypeScript 7.** Class: both. T3: `vite.config.ts:973`: `typeCheck: true,` (checked by `tsrs`, a Rust port of TypeScript 7). Orca: `package.json:403`: `"typescript": "^7.0.2",`.
- **B02. Point 1 (also issue 12, point 10): strict mode.** Class: both. T3: `tsconfig.base.json:13`: `"strict": true,`. Orca: `@electron-toolkit/tsconfig` 2.0.0 `"strict": true` (but with implicit `any` allowed, see D13).
- **B03. Point 1 and ADR 0006: Node is the runtime (not Bun or Deno).** Class: both. T3: `package.json:77`: `"node": "26.15.1"`. Orca: `package.json:439`: `"node": "24"`. (Orca also type-checks with Bun and has a Bun build of its headless server, `package.json:95`: `"build:orcad:bun"`.)
- **B04. Point 1: pnpm manages the packages.** Class: both. T3: `package.json:79`: `"packageManager": "pnpm@12.26.0"`. Orca: `package.json:441`: `"packageManager": "pnpm@12.18.0+sha512...`.
- **B05. Point 3 (also ADR 0007): React 19, Vite, Tailwind, shadcn/ui.** Class: both. T3: `pnpm-workspace.yaml:96`: "react: 19.3.0"; `apps/web/components.json:2`: `"$schema": "https://ui.shadcn.com/schema.json",`. Orca: `package.json:374`: `"react": "~19.3.1",`; `components.json:2`: `"$schema": "https://ui.shadcn.com/schema.json",`.
- **B06. Point 3: the Oxc React Compiler.** Class: both. T3: `apps/web/vite.config.ts:460`: `react({ compiler: true }),`. Orca: `electron.vite.config.ts:279`: `react(reactPluginOptions()),` (compiler on, with 15 files left out).
- **B07. Point 5 (also ADR 0007): Electron on macOS, Linux and Windows; the Shell starts and stops the Host.** Class: both. T3: `apps/desktop/package.json:25`: `"electron": "44.13.3",`; `apps/desktop/src/app/DesktopApp.ts:173`: `(instance) => instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),`. Orca: `package.json:333`: `"electron": "45.8.0",` (its host logic runs in Electron's main process, so it starts and stops with the app; see D05).
- **B08. Point 5: the interface is bundled into the Shell.** Class: both. T3: `apps/desktop/src/app/DesktopEnvironment.ts:219`: `clientAssetsDir: path.join(serverRoot, "apps/server/dist/client"),`. Orca: `src/main/window/app-window-factory.ts:312`: "void window.loadFile(desktopRendererHtmlPath(options.html))".
- **B09. Point 5 (also 9): folder picker and window controls go through Electron's bridge.** Class: both. T3: `apps/desktop/src/preload.ts:111`: `contextBridge.exposeInMainWorld("desktopBridge", {`. Orca: `src/preload/index.ts:236`: "contextBridge.exposeInMainWorld('api', api)".
- **B10. Point 9 (also ADR 0007): one build; the Host delivers it to a browser.** Class: both. T3: `apps/server/scripts/cli.ts:93`: `const webDist = path.join(repoRoot, "apps/web/dist");` (copied into the server's `dist/client`). Orca: `package.json:178`: `"build:web-from-renderer": "node config/scripts/development/web-client/project-renderer-web-client.mjs ...` and `src/main/runtime/rpc/transports/websocket/static-web-client-handler.ts:30`: "export function createStaticWebClientHandler(staticRoot: string): RequestListener {".

**Issue 12**

- **B11. Point 1 (part): oxlint and oxfmt.** Class: both. T3: `package.json:52`: `"fmt": "vp fmt",` (oxfmt) and `vite.config.ts:443` lint block (oxlint). Orca: `package.json:362-363`: `"oxfmt": "^0.82.0",` `"oxlint": "^1.97.0",`.
- **B12. Point 6 (also "Left out"): no regex-safety plugin.** Class: both. Neither lint config names one (searched `regexp`, `safe-regex`, `eslint-plugin-security` in T3 `vite.config.ts` and `package.json`, and Orca `.oxlintrc.json`, `config/oxlint-*.json`, `package.json`).
- **B13. Point 16 (part): Vitest, unit tests next to the source.** Class: both. T3: `package.json:49`: `"test": "vp run -r test",` (for example `apps/desktop/src/backend/DesktopBackendConfiguration.test.ts` beside its source). Orca: `config/scripts/ci/unit-selection/dependency-graph/ci-unit-files.mjs:8`: "'src/**/*.test.ts',".
- **B14. Point 16 (part): no coverage threshold.** Class: both. No threshold found in T3's Vite test settings or Orca's `config/vitest.config.ts` (searched `coverage`).
- **B15. Point 18 (part): a pre-commit hook formats and lints the staged files.** Class: both. T3: `.vite-hooks/pre-commit:1`: "vp staged". Orca: `.husky/pre-commit:2`: "lint-staged --quiet".
- **B16. Point 18 (part): the hook runs no tests and no knip.** Class: both. T3: `vite.config.ts:396`: format and lint only. Orca: `package.json:427-436`: lint and format commands only.
- **B17. Point 21 (part): CI runs lint, type check and tests on pull requests, on Linux.** Class: both. T3: `.github/workflows/ci.yml:4`: "pull_request:". Orca: `.github/workflows/pr.yml:5`: "pull_request:".
- **B18. Point 24 (part): an exception list for the minimum package age.** Class: both. T3: `pnpm-workspace.yaml:389`: "minimumReleaseAgeExclude:". Orca: `pnpm-workspace.yaml:12`: "minimumReleaseAgeExclude:".
- **B19. Point 25 (part): automatic dependency update pull requests stay off.** Class: both. T3: no `dependabot.yml` or Renovate file in the clone. Orca: `.github/dependabot.yml:3`: "# Automate only bundled ripgrep’s single pin; its hash invalidates SSH cache. Other dependency updates stay manual."
- **B20. "Left out": no spell check.** Class: both. No `cspell`, `typos` or `codespell` in either app's `package.json` or workflows (searched).

## 4. No decision to compare

- **N01. Issue 8, point 7:** restates ADR 0005's rules (numbered change stream, resume, one-time execution, version); ADR 0005 is outside this area and was not compared here.
- **N02. Issue 8, point 8:** which door other bots get is deferred to when that feature is designed; Daniel "leans towards the command line".
- **N03. Issue 12, point 19 (part):** the hook rejects "vertical slice" written without its first word: about how Daniel and agents write records on this repo.
- **N04. Issue 12, point 19 (part):** a line in `AGENTS.md` that `Fixes` or `Closes` closes an issue: instructions for agents on this repo.
- **N05. Issue 12, point 20 (part):** `AGENTS.md` lines telling agents to run `pnpm check` and never skip a hook: how agents work here. (For information: Orca also forbids skipping, `AGENTS.md:9`: "Never `--no-verify`."; the run-everything part is compared in D35.)
- **N06. Issue 12, point 22:** `main` stays unprotected: how Daniel works on this repo.
- **N07. Issue 12, point 25 (part):** secret scanning with push protection "was already on": records a fact.

## 5. Corrections

What the records say about the two apps, where the code contradicts or completes it.

### C01. Which phone app T3 Code is moving to (the correction that was waiting)

The record: ADR 0009, "The Phone App gets its own interface, built in React Native, as T3 Code has." Issue 8, point 10: "The Phone App is a second interface in React Native, as T3 Code has".

That is true of what T3 Code ships today, and leaves out where it says it is going:

- `docs/internals/18_client-parity.md:8-9`: "**`apps/mobile`**, the React Native app shipping today." / "**`apps/mobile-nitro`**, the Nitro UI client that will supersede `apps/mobile`. Every mobile change lands there too, not only in `apps/mobile`."
- `AGENTS.md:59`: "`apps/mobile` (React Native, shipping today) and `apps/mobile-nitro` (Nitro UI, the future mobile client)."
- `apps/mobile-nitro/README.md:1`: "# T3 Code on Nitro UI (trial)"; `:3-4`: "A trial port of the mobile client to [Nitro UI](https://github.com/margelo/nitro-ui) `0.6.1`, Margelo's" "Hermes renderer with UIKit/AndroidX hosts. React Native is not involved."
- Code, not only notes: it has its own package with `"nitro-ui-renderer": "0.6.1"` and `"react"` in `apps/mobile-nitro/package.json`; `.github/workflows/mobile-nitro-cd.yml:3-5` uploads its iPhone build to TestFlight (Apple's beta service) and builds an Android file; `.github/workflows/release.yml:845`: "# The Nitro UI Android app rides along on nightlies for beta testers. It must never".
- It is not finished: `apps/mobile-nitro/README.md:50` and `:64` say for two parts "Android is a stub."

So (inferred): T3 Code's stated direction is Nitro UI, which still uses React but replaces React Native. It is labelled a trial and both apps are maintained side by side. Nothing I read gives the reason for the change.

### C02. Orca's phone web page is its own React Native code, not the desktop interface

ADR 0009 says, under the option "The same web interface bundled into a phone app": "Orca's phone app is closer to this than the record said when Daniel chose. Its components are written in React Native, yet it shows its session and files screens as a web page that the desktop delivers into a web view". The second sentence is right. "Closer to this" leaves out that the page is the phone app's React Native screens compiled for the web, so Orca still writes two interfaces: `config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs:63`: "const entryPoint = join(mobileDir, 'web-entry', 'index.tsx')"; `:319`: "'react-native': 'react-native-web',"; `mobile/app/h/[hostId]/session/[worktreeId].web.tsx:2`: "import { MobileSessionRouteScreen } from '../../../../src/session/MobileSessionRouteScreen'" (the phone app's own screen). The phone sources import nothing from `src/renderer` (searched).

### C03. T3 Code's patch of Effect changes more than MCP

ADR 0006: "with a patch of its own that adds an MCP extension Effect has not shipped yet and leaves the runtime, Schema checking, RPC and atoms as published." The same patch also adds a new signature key type (ML-DSA) to Effect's `crypto` and `jose` modules and two fields in `Schema.ts`: `patches/effect@4.2.0.patch:4842`: "+ * - ML-DSA JWKs are `AKP` keys (RFC 9964), whose required `alg` names the"; `:4818`: "diff --git a/src/Schema.ts b/src/Schema.ts". T3 Code also patches two sibling packages: `pnpm-workspace.yaml:315`: `"@effect/platform-node-shared@4.2.0"` (how child processes are started) and `:279`: `"@effect/vitest@4.2.0"`.

### C04. T3 Code does have a minimum package age

Issue 12's table: "Minimum package age | nothing found". T3 Code uses pnpm 12.26.0 (`package.json:79`), whose built-in default is one day (https://pnpm.io/settings/dependency-resolution, fetched 25 December 2026: "Default: 1440"), and it keeps an exception list (`pnpm-workspace.yaml:389`: "minimumReleaseAgeExclude:").

### C05. DM Bench is not stricter than Orca on type casts

Issue 12, "Stricter than both apps": "The preset bans the `!` assertion, unsafe `as` casts and the `no-unsafe-*` family". For casts, Orca bans every `as` cast, not only unsafe ones, on changed lines: `config/oxlint-code-quality-casting.json:14`: `"typescript/consistent-type-assertions": ["error", { "assertionStyle": "never" }]`, run as a scan in `config/scripts/preflight/changed-checks/check-changed-code-quality.mjs`, with a written `SAFETY:` reason as the way out (`:522`). The rest of the sentence holds: neither app bans `!`, and neither has the `no-unsafe-*` family.

### C06. Orca's base compiler config, now read

Issue 12: "Orca's desktop configs set none themselves, and the base config they extend was not read." `@electron-toolkit/tsconfig` 2.0.0 sets `"strict": true`, `"isolatedModules": true` and `"noImplicitAny": false` (https://unpkg.com/@electron-toolkit/tsconfig@2.0.0/tsconfig.json, fetched 25 December 2026). So Orca has one of the seven options (`isolatedModules`), and allows implicit `any` in its desktop app.

### C07. "Neither app has an equivalent" to dependency-cruiser and the Harness-name rule

Issue 12: "**dependency-cruiser and the Harness-name rule**: neither app has an equivalent." Partial equivalents exist. Orca follows imports with a script (`config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs:3`: "esbuild reachability catches cross-file edges lint cannot"), forbids cycles (`config/oxlint-code-quality-native-plugins.json:17`), and fences two Claude strings into one file (`config/ast-grep/rules/claude-chat-entrypoint.yml`). T3 Code fails a web build on chunk cycles (`apps/web/vite.config.ts:264`).

### C08. How T3 Code switches rules off

Issue 12: "The valve is the one T3 Code uses: a rule that keeps firing on deliberate code is switched off with a comment saying why." T3 Code has one comment over one block (`vite.config.ts:466`: "// Off: every report in this repo was deliberate code, not a mistake.") and switches many others off with no comment (`vite.config.ts:505-531`, for example `"react-hooks/exhaustive-deps": "off",`).

### C09. "No root export" has two exceptions

Issue 12's Question: "Its packages list explicit entry points in `exports` and have no root export." `packages/audio-cpp/package.json:6` and `packages/tailscale/package.json:6` in T3 Code both have `".": "./src/index.ts"`.

### C10. The list of places stricter than both apps is incomplete

Issue 12: "Where it is stricter than T3 Code and Orca is listed under "Stricter than both apps" below". Also in neither app: the two complexity limits (D25, D26), `react/no-danger`, `no-new-func` and `no-script-url` (D50, D51), the commit-message check (D37), the whole-repo pre-commit hook (D33) and the run-everything command (D35).

### C11. Orca's host does not only live in Electron

Issue 8's table: "Electron 45.8.0, with the host logic inside Electron's main process (`docs/ARCHITECTURE.md:54`)". That is the default. The same page also describes a headless runtime without Electron (`docs/ARCHITECTURE.md:58`: "| `orcad`                        | The same runtime without Electron.").

## 6. Not read, not found, unsure

**Nothing was run of either app.** Claims about them are from code, config and their notes.

**Probes and downloads I did run** (in `/tmp/sc-etk`, none of them an app): oxlint 1.96.0 and 1.97.0 `--print-config` with each app's plugin and group settings (which rules a group switches on; T3 Code's Effect build of oxlint was assumed to group them the same); `@electron-toolkit/tsconfig` 2.0.0 from unpkg.com; `@effect/tsgo` 0.80.0 from npm (its `strict` preset); Electron's `releases.json`; pnpm's settings page.

**Judgement calls:** D02 (React Native: `both` if only the choice of React Native counts), D36 (CI on every push), D40 (phone browser), D63 (both apps have a minimum age; only the length differs), D65 (T3 Code's Dependabot setting is invisible), D66 (Node version: `both` if only the shipped app counts).

**Absence claims that rest on searches, not on reading every file:** no AI Elements, no complexity limit, no commit-message check, no spell check, no regex-safety plugin, no coverage threshold, no Electron import in T3 Code's server, no import sorting. I searched config files and the named folders; T3 Code's vendored `.repos` folder was left out.

**Not read:** most of T3 Code's own lint rules and Orca's static-analysis scripts beyond what is cited; most of Orca's 63 workflow files; either app's branch protection and repository settings (not in the clones); `mobile/.oxlintrc.json` and `docs/site` configs beyond a search; why T3 Code is moving to Nitro UI (no reason found in the files read).

**Not verified:** whether T3 Code's pre-commit hook really stops a commit on a type error (D34, read from config); what T3 Code gets from pnpm's one-day default in practice, since the default may fall back; whether Orca checks every message on both sides of its connection (D07); whether Orca's Relay-paired and web clients use one socket in every case (D08 rests on `remote-runtime-one-link.ts` and the subscription code).

**Outside this area:** ADR 0008's decisions were compared only where issue 8, points 6 and 8, record them.
