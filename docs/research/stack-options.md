# Options for the desktop shell, the phone app and the host runtime

Research for [ticket #15](https://github.com/DanielMulec/DM_Bench/issues/15), feeding "The technology stack" ([#8](https://github.com/DanielMulec/DM_Bench/issues/8)). Researched and fetched on **2026-12-24**. It supplies facts and makes no decision.

## Answer

1. **Desktop:** Electron, Tauri 2 and "no shell" (the Host serves a web page that is installed from the browser) can all sit next to a TypeScript Host.
2. Electron ships Chromium and Node itself. Tauri uses the operating system's browser engine (WebKitGTK on Linux, without WebRTC by default) and ships the Host as an extra binary.
3. **Phone:** Capacitor, Tauri mobile and an installed web app reuse the web interface. React Native/Expo reuses TypeScript logic, but web components such as the editors run in a web view inside it.
4. **Editors:** Monaco states that it does not support phone browsers or web views. CodeMirror 6 states that it does.
5. **Host runtime:** Node is named as supported by the Claude Agent SDK, the Codex SDK and Pi's SDK. Bun is named by the Claude SDK and Pi, Deno only by the Claude SDK. Antigravity and the Codex server are separate programs spoken to over pipes, so any runtime can drive them.
6. **Alternatives:** Flutter, Compose Multiplatform and native apps still need a web view for Monaco or CodeMirror, and a TypeScript or Python process to use the Claude Agent SDK.

## How to read this

- A statement with a source number like `[S3]` is what that source states. The sources are listed at the end.
- **Probe:** marks something observed on this machine (MacBook, Apple Silicon, macOS 27.2.1). No Harness was run, so no Herdr tab was created.
- **Inference:** marks my own conclusion. The "Cost" and "Rules out" lines under each option are all inferences.

Terms used:

| Term | Meaning |
|---|---|
| Desktop shell | The program that puts a web interface into a desktop window with its own icon, menus, tray and updates. |
| Web view | A browser engine embedded inside an app, showing web pages without browser chrome. |
| Chromium, WebKit | The browser engines behind Chrome/Edge and behind Safari. WebKitGTK is WebKit for Linux. |
| Sidecar | A second program that a shell ships and starts alongside itself. |
| PWA | Progressive web app: a website the user "installs", which then opens in its own window with its own icon. |
| Host runtime | The program that executes the Host's TypeScript: Node, Bun or Deno. |
| OTA update | "Over the air": replacing an app's script code without a new store release. |

## 1. Desktop shell (macOS, Linux, Windows)

### Current versions

| Option | Latest stable | Language of the shell | Browser engine |
|---|---|---|---|
| Electron | 45.8.2, 2026-12-18 (46.0.0 scheduled 2027-01-05) [S1] | JavaScript/TypeScript | Ships its own Chromium (156 in Electron 45) [S1] |
| Tauri 2 | 2.13.1, 2026-12-12 [S2] | Rust | System web view [S3] |
| Tauri 3 | 3.0.0-alpha.7, 2026-12-13 (pre-release) [S2] | Rust | System web view or bundled Chromium (CEF) [S4] |
| Electrobun | 2.0.8, 2026-12-01 [S5] | TypeScript main process on Bun by default; native layer in Zig, Objective-C, C++ [S5] | System web view, CEF optional [S5][S6] |
| Wails | 3.2.0, 2026-12-23 (3.0.0 on 2026-10-26) [S7] | Go | System web view |
| Neutralinojs, NW.js | 6.11.0 (2026-11-30), 0.123.0 (2026-12-21) [S8] | C++ / JavaScript | System web view / bundled Chromium (not examined further) |
| No shell (PWA) | not a package | none | The user's browser |

CEF (Chromium Embedded Framework) is Chromium packaged as a library.

### How a TypeScript Host runs next to each

| Option | How | Consequence |
|---|---|---|
| Electron | In the main process, or in a `utilityProcess`, a child process with Node and message ports [S9]. A separate plain Node process is also possible: the Electron binary acts as Node when `ELECTRON_RUN_AS_NODE` is set, unless the `runAsNode` setting is turned off at build time [S10]. | No second runtime to ship. Electron 45 bundles Node 24.24.0, Electron 46 bundles Node 26.15.1 [S1]. Native add-ons must be recompiled for Electron [S11]. |
| Tauri | As a sidecar. The official guide compiles the Node program into one binary with the `pkg` tool, or ships the Node runtime plus JavaScript files, and talks over stdin/stdout, a localhost server or local sockets [S12]. | Two toolchains (Rust and Node), one binary per platform target [S12], and a hand-built protocol between shell and Host. On macOS the bundler signs sidecars with the app's own entitlements; the request to change this was closed as "not planned" [S13]. |
| Electrobun | The main process already is Bun [S5]. | The Host would run on Bun by default (see section 4). |
| Wails | The shell is Go, so a TypeScript Host is a sidecar (inference). | As Tauri, with Go. |
| PWA | The Host is a normal background program that serves the interface over HTTP. | Something else must install, start and update the Host. |

**Inference:** if the Host is written as a process of its own that the interface reaches over a network-style protocol, which the phone and browser Remotes need anyway, then the shell is a thin and replaceable part. If Host logic lives inside Electron's main process or in Tauri's Rust, it is not. A Host inside the shell process also stops when that process quits, so a Remote would lose it.

**macOS and Linux detail for every shell:** graphical apps do not inherit the `PATH` set in shell startup files [S14]. A Host started from an icon has to locate the installed Harnesses some other way.

### Browser engine per platform

| Platform | Electron | Tauri 2 | Electrobun (default) | PWA |
|---|---|---|---|---|
| macOS | Chromium; needs Ventura (13) or later [S15] | WKWebView (WebKit), updated only with the OS [S3] | WKWebView; macOS 14+ [S6] | Safari "Add to Dock", Chrome or Edge [S16] |
| Linux | Chromium | WebKitGTK; version depends on the distribution [S3] | GTK WebKit 4.1 [S6] | User's browser |
| Windows | Chromium; Windows 10+ [S15] | WebView2 (Chromium), self-updating [S3] | WebView2 [S6] | User's browser |
| Android | n/a | System WebView (Chromium) [S3] | n/a | Chrome |
| iOS | n/a | WKWebView [S3] | n/a | Safari |

### Updates

| Option | macOS | Windows | Linux |
|---|---|---|---|
| Electron built-in `autoUpdater` | Yes; the app must be signed [S17] | Yes [S17] | No built-in support [S17] |
| `electron-updater` 6.8.11 (electron-builder) | Yes; signing required | Yes (NSIS installer) | AppImage, deb, rpm, pacman; package formats ask for a password [S18] |
| Tauri updater plugin | Yes | Yes | AppImage, deb, rpm [S19]. Updates must carry Tauri's own signature, which "cannot be disabled" [S20]. Not available on Android or iOS [S19]. |
| Electrobun | Static files on any HTTPS host, with optional delta patches [S21] | same | same |
| PWA | The page updates from the Host; updating the Host itself is DM Bench's own job (inference). | | |

Signing for macOS distribution needs the Apple Developer Program, 99 USD a year [S22].

### Known limits that touch the vision

- **Electron upkeep:** a new major every 8 weeks, and only the latest three are supported [S23]. Electron 45 reaches end of life on 2027-04-27 [S1].
- **Electron size:** the Electron 45.8.2 download is 121 MB (macOS arm64), 124 MB (Linux x64), 159 MB (Windows x64), compressed [S24]. Tauri states a minimal app can be under 600 KB [S25], not counting a Node sidecar (Node's macOS arm64 download is 53 MB compressed [S26]).
- **Harness binaries dwarf the shell:** the Claude Agent SDK's platform package holds a 340 MB `claude` binary (macOS arm64) [S27]; Codex's platform package is 389 MB unpacked [S28]. **Probe:** the installed `agy` (Antigravity) binary is 315 MB ([sizes](assets/stack-options/sizes.txt)). The SDK accepts `pathToClaudeCodeExecutable` to use another copy [S29], so bundling is a choice.
- **WebKitGTK and WebRTC** (the browser's live audio/video and peer connection technology): WebKit's GTK build switches `ENABLE_WEB_RTC` on only for experimental builds [S30], and a Tauri maintainer wrote on 2025-04-05 that "webkitgtk does not yet support webrtc" [S31].
- **WebKitGTK quality:** the Tauri issue asking to bundle Chromium instead is still open [S32]. A third-party app reported on 2026-10-03 that it moved its Linux builds to Tauri's alpha CEF runtime [S32]. Open CEF-runtime bugs include Linux keyboard input failing and an idle main thread at 100% CPU [S33].
- **Three engines (inference):** with Tauri or Electrobun the editor, Markdown editor and generated UI must be tested on WebKit (macOS), WebKitGTK (Linux) and Chromium (Windows). With Electron they meet one engine on all desktops. A browser Remote brings its own engine either way.
- **Screen and browser display:** the Chrome DevTools Protocol, which drives Chrome from outside, has `Page.startScreencast`, marked experimental [S34]. Playwright has a screencast interface [S35]. **Inference:** frames obtained this way are images that any web interface, on any shell or Remote, can draw. Electron can additionally place a real Chromium view inside its window (`WebContentsView`) [S36], but only on the Host's own screen; a phone still needs streamed frames. Electron's `desktopCapturer` captures the screen; on Linux with PipeWire it returns a single source, and macOS asks for consent [S37].

### Per option

**Electron**
- Cost: about 120 MB of download per platform, a major-version upgrade every few months, a security surface DM Bench must keep patched.
- Rules out: phones. It is desktop only, so the phone is always a separate project.

**Tauri 2**
- Cost: Rust in an otherwise TypeScript code base, a sidecar build per platform, three engines to test, WebKitGTK on Linux.
- Rules out: WebRTC in the interface on Linux without a custom WebKitGTK build. Tauri's own plugins are Rust crates compiled into the app [S38], so a native-side plugin cannot be added without a new build.

**Tauri 3 with CEF**
- Cost: building on an alpha; it brings back Chromium's size.
- Rules out: nothing yet known, but stability is unproven. Release date of 3.0 not found.

**Electrobun**
- Cost: a young project (repository created 2024-02) whose commits are overwhelmingly one person's (3,283 against at most 24 for any other contributor) [S39]; Host on Bun.
- Rules out: macOS 13 and older [S6]; phones.

**Wails**
- Cost: Go as a third language beside TypeScript. Its release notes say iOS and Android support are no longer experimental [S7]; I did not examine it further.

**No shell (PWA served by the Host)**
- Cost: DM Bench needs its own way to install and start the Host, and gets only what a browser allows. Installing requires HTTPS or localhost [S16].
- Rules out: a tray icon, control of the engine version and native window features. A single downloadable desktop app can be added later (inference).

## 2. Phone app (Android first, iOS later)

### Options

| Option | Version | What the screen is made of | Shares with the desktop web interface |
|---|---|---|---|
| Capacitor | 9.2.1, 2026-12-22 [S40] | The web interface in Android System WebView / WKWebView. Android 8+, iOS 16+ [S41] | Nearly everything (inference) |
| Tauri mobile | 2.13.1 | The same web interface in the system web view [S3] | Nearly everything (inference); no Node sidecar (the guide is desktop only [S12]), which a Remote does not need |
| Installed web app (PWA) | n/a | The browser | Everything; it can be the same build as the browser Remote (inference) |
| React Native with Expo | React Native 0.89.1 (2026-12-15); Expo SDK 58 is npm `latest` with React Native 0.88.2, SDK 59 is on `next` [S42] | Native views; `<div>` and other web elements are generally not supported [S43] | TypeScript logic and protocol types, not DOM components (inference) |

Expo has "DOM components": a file marked `'use dom'` runs React DOM code inside a web view. Data crosses an asynchronous bridge and must be serialisable, and they cannot render native children [S43].

In the reference clones, both T3 Code and Orca ship Expo apps and both depend on `react-native-webview` [S44]. Orca's mobile app builds separate web view bundles after install (terminal engine, math styles), and Orca's repository also builds a web app bundle for its mobile app to show in a web view [S45]. **Inference:** this shows the cost of the bridge in a real app of this kind. A further option follows from it: a thin native shell that loads the web interface from the Host.

Capacitor can load an external URL, but its type definitions say this is meant for live reload and "not intended for use in production" [S46]. Loading the interface from the Host that way is therefore unsupported; bundling the interface in the app is the supported path.

Capacitor on desktop exists only as a community project (`@capacitor-community/electron` 5.0.1) [S47].

### Notifications and background

A Remote is most useful when it says "a Session needs you". While the phone is idle this needs a push service in every option:

- Android's Doze mode suspends apps' network access while the phone lies unplugged and still with the screen off [S48]. Chrome can freeze a background page, stopping its timers and fetch callbacks [S49].

| Option | Push route | What the Host needs |
|---|---|---|
| PWA | Web Push. On iOS only for web apps added to the Home Screen (16.4+), without an Apple Developer membership [S50]. | Keys it generates itself; the protocol goes from an application server to the browser vendor's push service [S51]. |
| Capacitor | Official plugin over Firebase (Android) and APNs (iOS) [S52] | Server credentials for those services |
| Expo | Expo push service in front of FCM and APNs, or FCM/APNs directly [S53] | For Expo's service: the device's push token; by default no further authentication [S54] |
| Tauri | The notification plugin is supported on phones [S55], but push notifications are an open feature request since 2024-11 [S56] | A third-party or self-written plugin |

FCM (Firebase Cloud Messaging) is Google's push service, APNs is Apple's. Sending through FCM needs a service account key file [S57].

**Inference:** in an open-source app where every user runs their own Host, such a key cannot be shipped with the Host. Native push therefore needs a relay (Expo's service or one run by the project) or a Firebase project per user. Web Push needs neither, but the page must be served over HTTPS [S58]. Tailscale can issue HTTPS certificates; this publishes machine and tailnet names in public certificate logs [S59].

### Store and distribution rules

| Rule | Text | Why it matters |
|---|---|---|
| Apple 4.2 | An app must be more than "a repackaged website" [S60] | A web-view shell must feel like an app. |
| Apple 4.2.7 | Remote desktop apps that mirror "specific software or services" must connect only to a user-owned computer on a "local and LAN-based network", among other conditions [S60] | Whether a reviewer files DM Bench's Remote here is open. Tailscale or an invite link would not be a LAN. |
| Apple 2.5.2 and 4.7 | No downloaded code that changes the app's functionality, except that HTML5/JavaScript mini apps and plug-ins are allowed under conditions, including no exposure of native APIs without permission and an index of the offered software [S60] | Limits plugin interfaces fetched from the Host on iOS. |
| Google Play | No downloading executable code; the restriction "does not apply" to JavaScript in a web view or browser, though such code must not break Play policies [S61] | Plugin interfaces in a web view are possible. |
| Play, new personal accounts | 12 testers opted in for 14 days before public release [S62] | A step before a public Play listing. |
| Android developer verification | From 2026-09-30 in Brazil, Indonesia, Singapore and Thailand, everywhere in 2027: apps on certified devices need a verified developer, also outside Play [S63]. A free limited account covers up to 50 devices [S64]. | Affects handing out an APK from GitHub. |
| iOS without paying | Apps installed with a free account expire after 7 days [S65]. TestFlight and the store need the 99 USD programme [S22]. | Affects testing on an iPhone later. |

The App Store currently lists both "T3 Code - Remote Claude & more" (2.6.2) and "Orca IDE" (0.0.82), phone apps that control a computer running coding agents [S66]. **Inference:** Apple accepts this kind of app at least sometimes. It does not tell how DM Bench would be judged.

### How much can be shared, and plugins

**Inference:** with Capacitor, Tauri or a PWA there is one interface code base for desktop, phone and browser, with a phone layout. With Expo there are two interface code bases (DOM and native) unless the desktop and browser interface are also built from React Native components through React Native for Web [S67], in which case the editors are still DOM code.

Vision requirement "plugins install without restart":

- A web interface can load new JavaScript modules while running (inference from standard browser behaviour).
- A React Native app gets new JavaScript through EAS Update, applied "on their next app launch", and native code changes need a new build [S68]. Loading a plugin's interface live means putting it in a web view (inference).

### Per option

**Capacitor**
- Cost: a native project per phone platform, Firebase for push, one web interface that must feel good with touch and the on-screen keyboard.
- Rules out: native list and gesture performance; an official desktop target.

**Tauri mobile**
- Cost: Rust, Kotlin and Swift for anything the official plugins lack; push is not provided.
- Rules out: nothing further found. Tauri's 2.0 announcement said not all official plugins support phones [S69].

**PWA**
- Cost: the least code. HTTPS on every path to the Host. On iOS the user must add it to the Home Screen.
- Rules out: a store listing as such, native APIs beyond the browser's, and reliable background work.

**React Native with Expo**
- Cost: a second interface code base, a bridge to web views for editors, diffs and plugin interfaces, separate native releases.
- Rules out: sharing the desktop's DOM components except inside web views. In return it gives native navigation and lists.

## 3. Editors on the phone

| Editor | What the project itself states |
|---|---|
| Monaco (0.58.0, 2026-11-23) | README FAQ: "Is the editor supported in mobile browsers or mobile web app frameworks? No." [S70] The 2016 issue "Any Plan for Mobile" is still open [S71]. It also needs web workers, which it says do not work from `file://` pages [S70]. |
| CodeMirror 6 (`@codemirror/view` 6.44.5, 2026-12-24) | "Mobile Support: Use the platform's native selection and editing features on phones." [S72] |

CodeMirror details:

- Its code uses the browser's `EditContext` input interface on Android Chrome 126 and later [S73].
- Releases in November and December 2026 worked on Android selection handles, text lost to the iOS keyboard and iOS scrolling [S74]. Bugs remain open, including two Android selection bugs filed this month [S75]. **Inference:** phones are actively maintained and are also where edge cases keep appearing. Its bug tracker moved from GitHub to `code.haverbeke.berlin` [S75].

Both are DOM libraries. **Inference:** in React Native, Flutter or Compose they can run only inside a web view.

For the Markdown editor: Orca's phone app depends on TipTap, a web editor built on ProseMirror [S44]. I did not assess Markdown editors.

**Inference for the choice:** wanting one code editor on desktop and phone points to CodeMirror 6. Using Monaco on desktop (VS Code's own editor) means a second editor on the phone.

## 4. Host runtime: Node, Bun or Deno

### What each Harness route requires

| Route | Form | Runtime requirement |
|---|---|---|
| Claude Agent SDK 0.3.358 | TypeScript library that starts a native `claude` binary (optional package per platform) [S27] | `engines`: Node ≥ 18.14.0 [S27]. The `executable` option accepts `node`, `bun` or `deno` [S29]. |
| Codex SDK 0.180.0 | TypeScript library that starts the `codex` binary and exchanges JSON lines [S76] | Node 18+ [S76] |
| Codex app-server | Separate program; JSON-RPC over `stdio://` (default), Unix socket or WebSocket [S77]; can generate TypeScript types (`app-server generate-ts`) [S77] | None on the Host |
| Antigravity `agy acp` | Separate program; Agent Client Protocol (ACP, a JSON-RPC protocol between editors and agents) over stdio, since 1.5.0 [S78] | None on the Host; TypeScript library `@agentclientprotocol/sdk` 2.16.0 [S79] |
| Antigravity SDK | Python ≥ 3.10 with a bundled binary [S80] | Would add Python to the Host |
| Pi SDK 1.11.0 | TypeScript library running inside the Host | "Node.js or Bun"; `engines` Node ≥ 22.19.0 [S81] |
| Pi RPC mode | Separate `pi` process, JSON lines over pipes [S82] | Pi's own requirement |

What the other research tickets found about these routes overrides this table.

**Probe:** on this machine Node is 26.11.1; `pi` is a Node script installed under Homebrew; `claude`, `codex` and `agy` are separate installs ([log](assets/stack-options/probes.txt)). Bun and Deno are not installed. The `claude` binary in the SDK's macOS package is signed with Anthropic's Developer ID and the hardened runtime, so it can be started by another app as its own process ([log](assets/stack-options/probes.txt)).

### The three runtimes

| | Node | Bun 1.5.0 (2026-12-18) | Deno 2.9.10 (2026-12-22) |
|---|---|---|---|
| Support line | 24 LTS until 2028-04-30, 26 LTS (since 2026-10-28) until 2029-04-30; 22 ends 2027-04-30 [S83] | One release line | One release line |
| TypeScript | Type stripping stable from 24.12; ignores `tsconfig.json`; some syntax such as `enum` needs a flag [S84] | Runs TypeScript | Runs TypeScript |
| SQLite built in | `node:sqlite`, release candidate [S85] | `bun:sqlite` | not checked |
| Node compatibility | it is Node | Aims at 100%; reports itself as Node 26; some modules partial (`https`, `child_process`, `worker_threads`, `module` and others) [S86] | Compatibility layer; native add-ons need a local `node_modules` and `--allow-ffi` [S87] |
| Single-file binary | Single executable applications, "Active development" [S88] | `bun build --compile`; with the Claude SDK the binary must be embedded and extracted by hand (documented) [S89] | `deno compile` [S90] |
| Download, macOS arm64 | 53 MB (24.24.0) [S26] | 68 MB [S91] | 40 MB [S91] |
| Ownership and churn | OpenJS project | Owned by Anthropic, stays MIT [S92]; rewritten from Zig to Rust in 1.4 (2026-08-20), more libraries replaced in 1.5 [S93] | Deno company |

### Per option

**Node**
- Cost: a build step or the limits of type stripping; shipping a standalone Host is less polished than with Bun.
- Rules out: nothing among the Harness routes. It is what Electron already contains, so the Electron path needs no second runtime.

**Bun**
- Cost: following a fast-changing runtime; verifying each dependency. With Electron it is a second runtime, because Electron contains Node.
- Rules out: nothing stated by the Claude or Pi routes. The Codex SDK names only Node.

**Deno**
- Cost: permission flags, npm compatibility gaps, and least vendor statements.
- Rules out: the Pi SDK as documented (its pages name Node and Bun only), leaving Pi's RPC mode.

**Plugins without restart (inference):** all three can import new modules while running. Node keeps ES modules in a cache that `require.cache` does not reach [S94], so replacing or unloading a plugin cleanly suggests running plugins in separate processes or workers, on any runtime.

## 5. Alternatives to web technology

| | Flutter 3.50.4 (2026-12-21) [S95] | Compose Multiplatform 1.13.0 (2026-12-01) [S96] | Fully native |
|---|---|---|---|
| Language | Dart | Kotlin | Swift, Kotlin, C#, C/C++ or Rust |
| Five platforms | Android, iOS, macOS, Windows, Linux, plus web [S97] | Android, iOS, desktop stable; web is Beta [S98] | One code base per family: SwiftUI, Jetpack Compose, WinUI, GTK (inference) |
| Monaco or CodeMirror | Only in a web view. The official `webview_flutter` covers Android, iOS and macOS only [S99]; Linux and Windows need third-party packages [S100] | Only in a web view; on desktop I found only third-party libraries [S101] | Only in a web view |
| Browser Remote | Flutter's web build, or a second web client | The Beta web target, or a second web client | A separate web client is required |
| Plugins without restart | No built-in code push [S102] | No route found for loading new interface code on iOS | same |
| Host | A TypeScript or Python process remains for the Claude Agent SDK [S103] | same | same |

**Inference:** none of these removes web technology. Each needs a web view for the editors and a TypeScript (or Python) Host, so each adds a language and a bridge to them. What they could offer is native-feeling interfaces; whether that is worth it cannot be settled from documentation. React Native for every desktop is not an alternative either: the out-of-tree platforms it lists are macOS and Windows, plus a community Skia renderer for Linux and macOS [S104].

- Cost: at least two languages and two interface technologies.
- Rules out: sharing one editor, diff view, generated-UI renderer and plugin interface system across app and browser without embedding web views.

## Could not verify

- How fast or usable Monaco or CodeMirror 6 is on the Pixel 6, on an iPhone, or under WebKitGTK. Nothing was built or run on a device.
- Whether Electron, Tauri or any of the runtimes actually runs each Harness route end to end. No Harness was run.
- Whether Bun or Deno work with every package DM Bench would use. Only vendor statements were read.
- Whether WebKitGTK as packaged by any particular distribution has WebRTC enabled; I read the build default and a maintainer comment.
- Whether live display without WebRTC (images or a media stream over a socket) is smooth enough on any target.
- How Apple would classify DM Bench under guidelines 4.2.7 and 4.7.
- A release date or stability promise for Tauri 3 and its CEF runtime.
- Real installed sizes and memory use of a DM Bench-like app on each shell. Only download and package sizes were read.
- Who macOS asks for screen recording permission when a background Host captures the screen for computer use.
- Wails, Neutralinojs and NW.js in any depth. Wails and Compose desktop have no statement here beyond those cited.
- Whether an official desktop web view exists for Compose Multiplatform (none found; absence is not proof).

## Facts the waiting decisions should weigh

The facts are sourced above; the weighing in each point is my inference. None of it is a decision.

1. **The browser Remote forces a web interface anyway.** The vision's invite link needs one, whatever the desktop and phone use.
2. **Host as its own process** keeps the shell replaceable and lets phone and browser work when no window is open. Putting the Host inside the shell is less work at first (inference).
3. **Engine consistency against size:** Electron gives one engine on three desktops for about 120 MB; Tauri 2 is small but puts WebKitGTK on Linux, third in the platform order. With Harness binaries of 300 to 400 MB, the difference weighs less if binaries are bundled.
4. **macOS comes first and Android second**, so a phone path that reuses the desktop interface pays off early; a native-feeling phone app (Expo) is paid for with a second interface.
5. **The editor on the phone** is the hardest requirement: Monaco says no, CodeMirror 6 says yes with ongoing phone bugs. This choice can be made apart from the shell.
6. **Push notifications** decide more than they seem to: web push works from a self-hosted Host; native push needs credentials or a relay.
7. **Node is the common denominator** of the Harness routes and of Electron.
8. **Vertical slice 1 runs on the MacBook only** (issue #1). The phone path need not be built then, but the Host-Remote protocol and a web interface that a phone could use are what keep the options open (inference).
9. **Outside this ticket, but it touches the Claude route:** the Agent SDK documentation says Anthropic does not allow third-party developers to offer claude.ai login or rate limits in their products without approval [S103]. The vision relies on the user's own subscription. This belongs to ticket #2 and the Harness contract (#5).

## Clones, probes and what was removed

- No clone was made for this ticket. I read clones already under `references/` in the main checkout: `t3code` (fa1b6d7f, 2026-12-24), `orca` (bcf5e20a, 2026-12-24), `codex` (def35dc, 2026-12-17), `antigravity-cli` (d7c413c, 2026-12-24), `antigravity-sdk-python` (97c5c53, 2026-11-18).
- Probes: [assets/stack-options/probes.txt](assets/stack-options/probes.txt) and [sizes.txt](assets/stack-options/sizes.txt). Packages were downloaded with `npm pack` into `/tmp/dmbench-probes/stack-options/`; nothing was installed globally and no Harness setting was touched.
- Removed before committing: the code-signing team identifier from the signature output, and the home directory's user name from paths (written as `~`). No tokens, keys, cookies, email addresses or account ids were collected.

## Sources

All web pages fetched 2026-12-24.

- S1 Electron releases and schedule: https://releases.electronjs.org/releases.json , https://releases.electronjs.org/schedule.json
- S2 Tauri crate versions: https://crates.io/api/v1/crates/tauri
- S3 Tauri web view versions: https://v2.tauri.app/reference/webview-versions/ (source: tauri-apps/tauri-docs at 1b89860615)
- S4 https://github.com/tauri-apps/tauri/releases/tag/tauri-v3.0.0-alpha.0 and https://github.com/tauri-apps/tauri/releases/tag/tauri-runtime-cef-v3.0.0-alpha.8
- S5 https://github.com/blackboardsh/electrobun (README), https://github.com/blackboardsh/electrobun/releases/tag/v2.0.8
- S6 https://docs.electrobun.dev/electrobun/guides/cross-platform-development/
- S7 https://github.com/wailsapp/wails (README), https://github.com/wailsapp/wails/releases/tag/v3.2.0
- S8 https://github.com/neutralinojs/neutralinojs/releases , `npm view nw version time`
- S9 https://github.com/electron/electron/blob/v45.8.2/docs/api/utility-process.md
- S10 https://github.com/electron/electron/blob/v45.8.2/docs/api/environment-variables.md (lines 91-107), .../docs/tutorial/fuses.md (lines 26-36)
- S11 https://github.com/electron/electron/blob/v45.8.2/docs/tutorial/using-native-node-modules.md
- S12 https://v2.tauri.app/learn/sidecar-nodejs/
- S13 https://github.com/tauri-apps/tauri/issues/16211
- S14 https://v2.tauri.app/distribute/appimage/
- S15 https://github.com/electron/electron/blob/v45.8.2/README.md (lines 35-43)
- S16 https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable
- S17 https://github.com/electron/electron/blob/v45.8.2/docs/api/auto-updater.md (lines 13-14, 30-31)
- S18 https://www.electron.build/docs/features/auto-update/
- S19 https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/updater/Cargo.toml , .../src/updater.rs (lines 1213-1226)
- S20 https://v2.tauri.app/plugin/updater/
- S21 https://docs.electrobun.dev/electrobun/guides/updates/
- S22 https://developer.apple.com/programs/whats-included/
- S23 https://github.com/electron/electron/blob/v45.8.2/docs/tutorial/electron-timelines.md (lines 24, 65)
- S24 Asset sizes of https://github.com/electron/electron/releases/tag/v45.8.2
- S25 https://v2.tauri.app/start/
- S26 `Content-Length` of https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-arm64.tar.gz
- S27 `npm pack @anthropic-ai/claude-agent-sdk@0.3.358`: `package.json`, `README.md`, `manifest.json` (binary sizes per platform)
- S28 `npm view @openai/codex@0.180.0-darwin-arm64 dist.unpackedSize`
- S29 Same package as S27: `sdk.d.ts` lines 1993-1997 and 2351-2354
- S30 https://github.com/WebKit/WebKit/blob/37b635de59/Source/cmake/OptionsGTK.cmake (line 142)
- S31 https://github.com/tauri-apps/tauri/issues/13143
- S32 https://github.com/tauri-apps/tauri/issues/14963
- S33 https://github.com/tauri-apps/tauri/issues/16251 , https://github.com/tauri-apps/tauri/issues/16189
- S34 https://github.com/ChromeDevTools/devtools-protocol/blob/d9f7068cd1/json/browser_protocol.json
- S35 https://playwright.dev/docs/api/class-screencast
- S36 https://github.com/electron/electron/blob/v45.8.2/docs/api/web-contents-view.md
- S37 https://github.com/electron/electron/blob/v45.8.2/docs/api/desktop-capturer.md (lines 122-134)
- S38 https://v2.tauri.app/develop/plugins/
- S39 `gh api repos/blackboardsh/electrobun` and `.../contributors`
- S40 https://github.com/ionic-team/capacitor/releases
- S41 ionic-team/capacitor-docs at 7cc9c1f159: `docs/main/android/index.md` line 19, `docs/main/ios/index.md` line 18
- S42 `npm view expo dist-tags`, `npm view react-native version time`, https://github.com/expo/expo/blob/sdk-58/packages/expo/bundledNativeModules.json
- S43 https://docs.expo.dev/guides/dom-components/ (source: expo/expo at 91528baad1)
- S44 `references/t3code/apps/mobile/package.json` lines 84, 128, 139; `references/orca/mobile/package.json` lines 33-34, 40, 73, 81
- S45 `references/orca/mobile/package.json` line 11, `references/orca/mobile/scripts/build-terminal-webview-engine.mjs`, `references/orca/package.json` line 180, `references/orca/mobile/src/mobile-web-shell/`
- S46 https://github.com/ionic-team/capacitor/blob/9.2.1/cli/src/declarations.ts (lines 641-650)
- S47 https://github.com/capacitor-community/electron , `npm view @capacitor-community/electron`
- S48 https://developer.android.com/training/monitoring-device-state/doze-standby
- S49 https://developer.chrome.com/docs/web-platform/page-lifecycle-api
- S50 https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- S51 https://www.rfc-editor.org/rfc/rfc8292.txt (VAPID) and RFC 8030
- S52 ionic-team/capacitor-docs at 7cc9c1f159: `docs/apis/push-notifications.md`
- S53 https://docs.expo.dev/push-notifications/overview/ , https://docs.expo.dev/push-notifications/sending-notifications-custom/
- S54 https://docs.expo.dev/push-notifications/sending-notifications/ (HTTP/2 API and "Additional security")
- S55 https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/notification/Cargo.toml
- S56 https://github.com/tauri-apps/tauri/issues/11651
- S57 https://firebase.google.com/docs/cloud-messaging/send/v1-api
- S58 https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts/features_restricted_to_secure_contexts
- S59 https://tailscale.com/kb/1153/enabling-https
- S60 https://developer.apple.com/app-store/review/guidelines/
- S61 https://support.google.com/googleplay/android-developer/answer/9888379
- S62 https://support.google.com/googleplay/android-developer/answer/14151465
- S63 https://developer.android.com/developer-verification
- S64 https://developer.android.com/developer-verification/guides/limited-distribution
- S65 https://developer.apple.com/support/compare-memberships/
- S66 https://itunes.apple.com/lookup?id=6787819824 , https://itunes.apple.com/lookup?id=6766130217
- S67 https://docs.expo.dev/workflow/web/
- S68 https://docs.expo.dev/eas-update/introduction/
- S69 https://v2.tauri.app/blog/tauri-20/
- S70 `npm pack monaco-editor@0.58.0`: `README.md` lines 102-106
- S71 https://github.com/microsoft/monaco-editor/issues/246
- S72 https://codemirror.net/
- S73 `@codemirror/view@6.44.5` `dist/index.js` lines 7396-7401
- S74 Same package, `CHANGELOG.md` entries 6.44.0 to 6.44.4
- S75 https://code.haverbeke.berlin/codemirror/dev/issues (#1823, #1826, #1780); https://github.com/codemirror/dev (archived, points there)
- S76 `references/codex/sdk/typescript/README.md` lines 5 and 13; `npm view @openai/codex-sdk engines`
- S77 `references/codex/codex-rs/app-server/src/main.rs` lines 46-47; `references/codex/codex-rs/cli/src/main.rs` line 651
- S78 `references/antigravity-cli/CHANGELOG.md` line 1109 (release 1.5.0)
- S79 `npm view @agentclientprotocol/sdk`; `references/agent-client-protocol/README.md`
- S80 `references/antigravity-sdk-python/README.md`, `pyproject.toml` line 25
- S81 `npm pack @earendil-works/pi-coding-agent@1.11.0`: `docs/sdk.md` line 3, `package.json` `engines`
- S82 Same package, `docs/rpc.md` lines 1-10
- S83 https://github.com/nodejs/Release/blob/main/schedule.json
- S84 https://github.com/nodejs/node/blob/v24.24.0/doc/api/typescript.md
- S85 https://github.com/nodejs/node/blob/v26.15.1/doc/api/sqlite.md (line 18)
- S86 https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/runtime/nodejs-compat.mdx ; https://bun.com/1.5
- S87 denoland/docs at d80c71ec75: `runtime/fundamentals/node.md`
- S88 https://github.com/nodejs/node/blob/v26.15.1/doc/api/single-executable-applications.md
- S89 https://code.claude.com/docs/en/agent-sdk/typescript and the README in S27
- S90 https://docs.deno.com/runtime/reference/cli/compile/
- S91 Asset sizes of the Bun 1.5.0 and Deno 2.9.10 GitHub releases
- S92 https://bun.com/blog/bun-joins-anthropic
- S93 https://bun.com/blog/bun-v1.4.0 , https://bun.com/1.5
- S94 https://github.com/nodejs/node/blob/v24.24.0/doc/api/esm.md (lines 674-677)
- S95 https://storage.googleapis.com/flutter_infra_release/releases/releases_macos.json
- S96 https://github.com/JetBrains/compose-multiplatform/releases/tag/v1.13.0
- S97 https://docs.flutter.dev/reference/supported-platforms
- S98 https://kotlinlang.org/docs/multiplatform/supported-platforms.html
- S99 https://pub.dev/packages/webview_flutter (4.14.1)
- S100 https://pub.dev/packages/webview_cef (0.7.0), https://pub.dev/packages/flutter_inappwebview (6.1.5; no Linux)
- S101 https://github.com/KevinnZou/compose-webview-multiplatform
- S102 https://docs.flutter.dev/resources/faq ("Does Flutter support code push?")
- S103 https://code.claude.com/docs/en/agent-sdk/overview (TypeScript and Python SDKs; line 53 of the Markdown version for the login statement)
- S104 https://reactnative.dev/docs/out-of-tree-platforms
