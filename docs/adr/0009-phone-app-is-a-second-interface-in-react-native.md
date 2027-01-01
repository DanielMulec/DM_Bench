# The Phone App is a second interface in React Native

The Phone App gets its own interface, built in React Native, as T3 Code and Orca have. The recommendation was the web interface of ADR 0007 bundled into a phone app, which would be one interface to build. Daniel chose React Native on 25 December 2026, following T3 Code and Orca, when the record said both phone apps were built that way; earlier he had asked that people notice no loss of performance on desktop or phone, and nobody had measured how fast the web interface draws on the Pixel 6.

## Considered Options

- **The same web interface bundled into a phone app**, with Capacitor as the candidate: the recommendation, because every later feature would be built once. Orca's phone app is closer to this than the record said when Daniel chose: its components are React Native, yet its session and files screens are a web page that the desktop serves, built from the phone app's own React Native code. So Orca also writes a second interface. Daniel kept React Native on 25 December 2026, knowing this (`references/orca/mobile/`, read, not run).
- **A phone client on Nitro UI**, a renderer that draws React components as native views without React Native: what T3 Code is trialling. Its notes say `apps/mobile-nitro` will supersede `apps/mobile`; its README says "React Native is not involved" and that it reuses `@t3tools/client-runtime` unchanged. Parts of it are stubs on Android, and no reason or date for the move was found (`references/t3code/apps/mobile-nitro/`, read, not run). Daniel kept React Native on 26 December 2026, knowing this.

## Consequences

- Every feature the phone shows is built twice. T3 Code requires each user-visible change on all its clients in the same pull request.
- The Client's connection and state code is kept apart from the components (ADR 0006), so the Phone App reuses it. T3 Code shares such code between its web and phone clients.
- A web view is the candidate for showing a web library such as a code editor in the Phone App. T3 Code's and Orca's phone apps both include `react-native-webview`, which does not show that an editor works in it. Whether Monaco or CodeMirror 6 works in that web view is not verified: Monaco's README answers "No." for mobile web app frameworks, CodeMirror's home page lists "Mobile Support" (`references/snapshots/2026-12-24/stack-options/`), and nothing was run on a phone.
- A browser on a phone still gets the web interface from the Host, so that interface has to work on a narrow touch screen too.
