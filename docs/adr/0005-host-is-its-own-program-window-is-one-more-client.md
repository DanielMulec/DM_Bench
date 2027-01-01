# The Host is its own program and the Window is one more Client

The Host runs as a standalone program that owns Harnesses and all shared state; every Client—including the local Window—connects to it over one network path with no private channel for Projects, Sessions or Harnesses. We chose this so the browser and Phone App share the exact same path and cannot fall behind on a weaker one, as happened with Orca's window-only IPC channels. The desktop Shell starts and stops the Host, and the Host never depends on a Window or Electron.

## Considered Options

- **Host logic inside Electron's main process with window-only IPC** (Orca's default): rejected because it creates a second, privileged path that remote Clients miss.
- **Mirrored screen across devices**: rejected because two devices need to view different Sessions; shared state keeps actions live on both instead.

## Consequences

- Only the Host mutates shared state; Clients send idempotent requests and reflect what the Host reports (aside from optimistically showing the user's own message).
- The Window–Shell channel carries only Host-machine concerns (folder picker, window controls, system notifications).
- Every Project and Session belongs to one Host with non-colliding UUIDs, and the connection carries a protocol version.
