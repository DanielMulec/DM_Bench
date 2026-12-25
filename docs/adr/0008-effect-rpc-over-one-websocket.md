# Effect RPC over one WebSocket carries the connection

A Client talks to the Host over one WebSocket that carries Effect RPC in its own JSON format, with plain HTTP on the same port for large content such as images. The Host's methods are Effect code (ADR 0006), and Effect RPC already ships streaming answers, reconnecting, noticing a dead connection and a hook before every method for the access check (ADR 0014). T3 Code's connection uses the same library. It switches the library's own reconnecting and pinging off and does both itself (`references/t3code/packages/client-runtime/src/rpc/session.ts:614-618`, `references/t3code/docs/internals/09_connection-runtime.md:9-10`, read, not run).

## Considered Options

- **tRPC**: rejected. It would need a bridge at every method and a second way to declare message shapes.
- **A protocol of our own in JSON-RPC form**, which a program in any language could speak: the first recommendation, dropped once Effect was chosen, because it would rebuild what Effect RPC ships.
- **Effect RPC's plain JSON-RPC form**: rejected. It carries no streams, and the live stream of Session changes is the core of the connection.

## Consequences

- A program written without Effect cannot readily speak this format.
- Effect marks its RPC modules as unstable, which is one reason Effect is pinned (ADR 0006).
- The rules of ADR 0005 stay ours on top of Effect RPC: the numbered stream of each Session's changes, resuming it, carrying out a repeated request once, and the version.
