# The Client holds its state in Effect atoms

The Client has one state library, Effect's atoms, bound to React by `@effect/atom-react`. It holds what the Host reports and what a device keeps itself (ADR 0005). There is no second state library. What only one screen needs, such as which rows are unfolded, may be React's own state, and which Session is open may be the page's address. We chose this because the Client's connection and state code is Effect and is reused by the Phone App (ADRs 0006 and 0009), and atoms ship inside the pinned `effect` 4.2.0. T3 Code holds its threads in atoms in a package its phone apps share, and its phone app has no second state library (`references/t3code/packages/client-runtime/src/state/threads.ts:16`, `references/t3code/apps/mobile/package.json:56`, read). Orca's desktop mostly uses Zustand in one large store and about 30 smaller ones, beside tables of its own, and its phone app shares none of it.

## Considered Options

- **Zustand for everything**, as Orca's desktop mostly does: better known and better documented, rejected. What the Host reports arrives through Effect, so every piece would need a bridge into the store, and Orca's phone app shares none of that store.
- **Atoms for what the Host reports and Zustand for the interface's own state**, as T3 Code's web app has: rejected. It is two ways to hold state, T3 Code already mirrors one Zustand store into an atom, and a few server answers sit in Zustand too (`references/t3code/apps/web/src/composerDraftStore.ts:4967`, `references/t3code/apps/web/src/components/pullRequest/guide/guideRunStore.ts:9-22`, read).

## Consequences

- Atoms are documented more thinly than Zustand.
- The state code holds no React, so the Phone App reuses it (ADR 0009). Each Module holds its own atoms in its state half (ADR 0031).
