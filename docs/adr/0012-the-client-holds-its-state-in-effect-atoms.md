# The Client holds its state in Effect atoms

The Client uses one state library: Effect atoms (bound to React via `@effect/atom-react`) for everything the Host reports and device-local state, with no second state library. Screen-local UI state (such as unfolded rows) may stay in React state, and the open Session may live in the page address. This avoids bridging Effect streams into another store and keeps all Client state shareable with the React Native Phone App.

## Considered Options

- **Zustand for everything** (as Orca's desktop mostly does): better documented, rejected because it forces a bridge from Effect and Orca's phone app shares none of it.
- **Atoms for server state, Zustand for UI state** (as T3 Code's web app does): rejected to avoid maintaining two stores and mirroring state between them.

## Consequences

- Effect atoms have thinner documentation than Zustand.
- Client and Module state halves hold no React (enforced by `.dependency-cruiser.cjs` and `dm-bench/no-use-effect`).
