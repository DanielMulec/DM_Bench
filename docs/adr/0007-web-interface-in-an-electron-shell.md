# A web interface in an Electron Shell

The desktop and browser interface is built with React, Tailwind and shadcn/ui inside an Electron Shell on macOS, Linux and Windows. Because the browser Remote requires a web UI and the planned editors are web libraries, building one web interface avoids a second stack. Electron gives a single Chromium engine across all three OSes and bundles the Node runtime that runs the Host.

## Considered Options

- **Tauri 2**: smaller download, rejected because it uses a Rust shell, requires shipping Node separately, and splits rendering across WebKit and Chromium.
- **Flutter, Compose Multiplatform or native UI**: rejected because each still needs an embedded browser for web editors and duplicates the web UI.

## Consequences

- The Host serves the same interface build to remote browsers, so the renderer must work without Shell APIs and on narrow touch screens.
