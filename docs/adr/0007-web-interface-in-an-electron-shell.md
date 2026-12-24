# A web interface in an Electron Shell

The interface is built with web technology (React, Tailwind and shadcn/ui components), because the browser Remote needs a web page whatever the desktop uses and the editors the vision names are web libraries. On macOS, Linux and Windows the Shell is Electron, which gives one browser engine on all three and already contains Node, so the Shell starts the Host as its own process on that Node. T3 Code and Orca both stand on React, shadcn/ui and Electron.

## Considered Options

- **Tauri 2**: a much smaller download, rejected. Its shell is written in Rust, Node would ship as an extra program, and the interface would run on each system's own web view: WebKit on macOS and Linux, Chromium on Windows.
- **Flutter, Compose Multiplatform or native interfaces**: rejected. Each needs an embedded browser engine for the editors, and each would be a second interface technology beside the web page.

## Consequences

- The Host delivers the same interface build to a browser on another device, so the Window's interface shows in a browser as it is.
- The interface uses the folder picker and the window controls only where the Shell offers them.
- The Phone App does not use this interface: it gets its own in React Native (ADR 0009). A browser on a phone does get it, so it has to work on a narrow touch screen.
