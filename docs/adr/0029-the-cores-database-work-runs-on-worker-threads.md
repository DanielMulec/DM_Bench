# The Core's database work runs on worker threads

All Core and Module database access goes through DM Bench's own `SqlClient` adapter over `node:sqlite`, designed so one writer worker thread and marked-read reader threads keep the Client-serving thread free of disk stalls, matching T3 Code and Orca. Today the database runs on one connection on the Host's own thread behind that same adapter (`docs/departures.md`, D-44), and worker threads are added only if a pause is measured.

## Considered Options

- **Effect's `@effect/sql-sqlite-node` client**: dropped because it holds a single connection whose waits block the Node event loop, matching neither app.
- **Start on `@effect/sql-sqlite-node` and migrate later**: rejected so moving to worker threads changes zero callers.

## Consequences

- Until a pause is measured, D-44 keeps the single Host-thread connection in place behind the custom adapter.
- Reader count and whether WAL checkpointing gets its own thread are deferred until worker threads are built.
- Moving writes onto a worker keeps Clients responsive, though writes still wait for disk on the writer.
