# A web interface, bundled in an Electron Shell

The interface is built with web technology (React, Tailwind and shadcn/ui components), because the browser Remote needs a web page whatever the desktop uses and the editors the vision names are web libraries. On macOS, Linux and Windows the Shell is Electron, which gives one browser engine on all three and already contains Node: the Shell carries the interface bundled and starts the Host as its own process on that Node. T3 Code and Orca both stand on React, shadcn/ui and Electron.

## Considered Options

- **Tauri 2**: a much smaller download, rejected. Its shell is written in Rust, Node would ship as an extra program, and the interface would run on each system's own web view: WebKit on macOS and Linux, Chromium on Windows.
- **The Host delivers the interface to the Window as well**: one way for the interface to start, rejected. Daniel wants nothing fetched at start, and T3 Code and Orca both bundle the interface in their desktop programs.
- **Flutter, Compose Multiplatform or native interfaces**: rejected. Each needs an embedded browser engine for the editors, and each would be a second interface technology beside the web page.

## Consequences

- The Host delivers the same interface build to a browser on another device, so the Window's interface shows in a browser as it is. The interface therefore starts in two ways: bundled in the Shell, or fetched from the Host.
- The interface uses the folder picker and the window controls only where the Shell offers them.
- The path to the phone is open. The lean is the same web interface bundled into a phone app, with no second interface in React Native as T3 Code and Orca have. It is decided before the first phone slice, after the session view has been tried on the Pixel 6.
- If the phone gets the web interface, the code editor is CodeMirror 6, because Monaco states that it does not support phone browsers.
