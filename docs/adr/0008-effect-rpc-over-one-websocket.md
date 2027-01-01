# Effect RPC over one WebSocket carries the connection

Clients talk to the Host over one WebSocket carrying Effect RPC's own JSON format, with plain HTTP on the same port for large payloads such as images. Because the Host is already Effect, Effect RPC provides streaming, reconnection, dead-connection detection and pre-method access middleware without bridging schemas. Unlike T3 Code, DM Bench leaves Effect RPC's own socket reconnection enabled rather than replacing it with custom reconnect/ping logic.

## Considered Options

- **tRPC**: rejected because it adds a bridge and a second schema layer at every method.
- **Custom JSON-RPC protocol**: initially recommended for language-agnostic clients, dropped once Effect was chosen.
- **Effect RPC's plain JSON-RPC mode**: rejected because it cannot carry the live Session change streams.

## Consequences

- Non-Effect clients cannot readily speak this wire format.
- Effect marks its RPC modules unstable, reinforcing the exact Effect version pin.
