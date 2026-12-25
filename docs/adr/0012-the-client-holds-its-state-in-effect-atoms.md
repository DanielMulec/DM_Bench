# The Client holds its state in Effect atoms

The Client keeps all its state in Effect's atoms, bound to React by `@effect/atom-react`: what the Host reports, and the three things a device keeps itself (ADR 0005). There is no second state library. We chose this because the Client's connection and state code is Effect and is reused by the Phone App (ADRs 0006 and 0009), and atoms ship inside the pinned `effect` 4.2.0. T3 Code holds everything from its server in atoms, in a package its phone app shares, and that phone app has no second state library (`references/t3code/apps/mobile/package.json:56` lists `@effect/atom-react` and no Zustand, read): what only one screen needs, such as which rows are unfolded, it keeps in React's own state (`references/t3code/apps/mobile/src/features/threads/ThreadFeed.tsx:1717`, read).

## Considered Options

- **Zustand for everything**, as Orca has in one store of 53 slices: better known and better documented, rejected. What the Host reports arrives through Effect, so every piece would need a bridge into the store, and Orca's phone app shares none of that store.
- **Atoms for what the Host reports and Zustand for the interface's own state**, as T3 Code's web app has: rejected. It is two ways to hold state, T3 Code records no reason for having both, and it already mirrors one of its Zustand stores into an atom.

## Consequences

- Atoms are documented more thinly than Zustand.
- The state code holds no React, so the Phone App reuses it (ADR 0009). Each Module holds its own atoms in its state half (ADR 0010).
