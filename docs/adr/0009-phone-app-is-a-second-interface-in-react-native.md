# The phone app is a second interface in React Native

The phone app gets its own interface, built in React Native, as T3 Code and Orca have. The recommendation was the web interface of ADR 0007 bundled into a phone app, which is one interface to build. Daniel chose React Native, following the two apps; earlier in the decision he had asked that people notice no loss of performance on desktop or phone, and nobody had measured how fast the web interface draws on the Pixel 6.

## Considered Options

- **The same web interface bundled into a phone app**, with Capacitor as the candidate: the recommendation, because every later feature is built once.

## Consequences

- Every feature the phone shows is built twice. T3 Code requires each user-visible change on all its clients in the same pull request.
- The Client's connection and state code is kept apart from the components (ADR 0006), so the phone app reuses it. T3 Code shares such code between its web and phone clients.
- A web library such as a code editor runs inside a web view in a React Native app; T3 Code's and Orca's phone apps both include one. The phone therefore no longer decides between Monaco and CodeMirror 6.
- A browser on a phone still gets the web interface from the Host, so that interface has to work on a narrow touch screen too.
