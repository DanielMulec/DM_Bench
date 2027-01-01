# The Phone App is a second interface in React Native

The Phone App is a separate React Native interface rather than the web interface wrapped for mobile. Bundling the web UI (e.g. Capacitor) was recommended so every feature would be built once, but Daniel chose React Native (25 December 2026) for native responsiveness and reaffirmed it after learning Orca renders session/files screens in a web view and T3 Code is trialling Nitro UI.

## Considered Options

- **Web interface bundled via Capacitor**: recommended to avoid building UI twice, rejected for unmeasured mobile web performance.
- **Nitro UI** (T3 Code's experimental native React renderer): rejected on 26 December 2026 because Android support still contains stubs and no migration rationale or timeline was found.

## Consequences

- Every phone-visible feature is built twice, while the React-free Client connection and state code is shared.
- A phone browser still receives the web build, so the web UI must work on narrow touch screens too.
