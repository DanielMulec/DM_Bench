# TypeScript with Effect, a React web interface inside Electron, Effect RPC over a WebSocket

DM Bench is written in TypeScript. The Host is a Node program written with the Effect framework. The interface is built with web technology (React, Tailwind and shadcn/ui components) and runs inside Electron on macOS, Linux and Windows: the Shell carries the interface bundled and starts the Host as its own process on the Node that Electron contains. A Client talks to the Host over one WebSocket that carries Effect RPC.

We chose web technology because the browser Remote needs a web page whatever the desktop uses, and because the editors the vision names are web libraries. We chose Electron because it gives one browser engine on all three desktops and already contains Node. T3 Code and Orca both stand on TypeScript, Node, React, shadcn/ui and Electron, and T3 Code also on Effect and Effect RPC.

## Considered Options

- **Plain TypeScript without Effect**, as Orca is written: recommended during the decision, because Effect shapes every function and leaving it later means rewriting the Host. Daniel chose Effect.
- **tRPC**: rejected. The Host's methods are Effect code, so tRPC would need a bridge at every method and a second way to declare message shapes.
- **A protocol of our own in JSON-RPC form**: rejected once Effect was chosen, because Effect RPC already ships streaming answers, reconnecting, noticing a dead connection and a hook before every method. Effect RPC can also write plain JSON-RPC, but that form carries no streams, and the live stream of Session changes is the core of the connection.
- **Tauri 2**: a much smaller download, rejected. Its shell is written in Rust, Node would ship as an extra program, and macOS, Linux and Windows would each bring a different browser engine.
- **The Host delivers the interface to the Window as well**: one way for the interface to start, rejected. Daniel wants nothing fetched at start, and T3 Code and Orca both bundle the interface in the desktop app.
- **Flutter, Compose Multiplatform or native interfaces**: rejected. Each needs an embedded browser engine for the editors, and each would be a second interface technology beside the web page.
- **Bun or Deno for the Host**: rejected. Codex's SDK names only Node, and Electron already contains Node.

## Consequences

- Effect is pinned at exactly 4.2.0, the version T3 Code runs. Effect marks its RPC modules as unstable, so moving to another version is a deliberate step.
- The Client's connection and state code is written with Effect and kept apart from the components, which are plain React.
- Message shapes are declared once with Effect's Schema and checked on both sides. zod stays only where the Claude Agent SDK asks for it.
- Clients speak Effect RPC's own JSON format, which a program written without Effect cannot readily speak. Other bots that control DM Bench later get a door of their own, an MCP server onto the same Host functions, as T3 Code offers.
- Large content such as images travels over plain HTTP on the same port.
- The Host delivers the same interface build to a browser on another device, so the Window's interface shows in a browser as it is. The interface uses the folder picker and the window controls only where the Shell offers them. The interface therefore starts in two ways: bundled in the Shell, or fetched from the Host.
- The Host is a plain Node program and never uses Electron, so it can run without the Shell later (ADR 0005). Its Node version is the one Electron ships.
- The path to the phone is open. The lean is the same web interface bundled into a phone app, with no second interface in React Native as T3 Code and Orca have. It is decided before the first phone slice, after the session view has been tried on the Pixel 6. Keeping the Client's connection and state code apart from the components leaves a native phone interface possible.
- If the phone gets the web interface, the code editor is CodeMirror 6, because Monaco states that it does not support phone browsers.
