# The Phone App is a second interface in React Native

The Phone App gets its own interface, built in React Native, as T3 Code has. The recommendation was the web interface of ADR 0007 bundled into a phone app, which is one interface to build. Daniel chose React Native, following T3 Code and Orca, when the record said both phone apps were built that way; earlier in the decision he had asked that people notice no loss of performance on desktop or phone, and nobody had measured how fast the web interface draws on the Pixel 6.

## Considered Options

- **The same web interface bundled into a phone app**, with Capacitor as the candidate: the recommendation, because every later feature is built once. Orca's phone app is closer to this than the record said when Daniel chose. Its components are written in React Native, yet it shows its session and files screens as a web page that the desktop delivers into a web view: "The desktop serves the bundle" (`references/orca/mobile/app/h/[hostId]/session/[worktreeId].tsx:31`) and "The phone session renders in the host-served page" (`references/orca/mobile/web-entry/web-overrides.json`). The files screen mounts the same shell (`references/orca/mobile/app/h/[hostId]/files/[worktreeId].tsx:45`), and the shell draws a native view that creates the phone's web view (`references/orca/mobile/src/mobile-web-shell/MobileWebShellScreen.tsx:405`, `references/orca/mobile/modules/orca-mobile-web-shell/ios/MobileWebShellDocument.swift:251`). All read on 25 December 2026 and not run. Daniel kept React Native that day, knowing this.

## Consequences

- Every feature the phone shows is built twice. T3 Code requires each user-visible change on all its clients in the same pull request.
- The Client's connection and state code is kept apart from the components (ADR 0006), so the Phone App reuses it. T3 Code shares such code between its web and phone clients.
- A web view is the candidate for showing a web library such as a code editor in the Phone App. T3 Code's and Orca's phone apps both include `react-native-webview` (`references/t3code/apps/mobile/package.json:139`, `references/orca/mobile/package.json:81`), which does not show that an editor works in it. Whether Monaco or CodeMirror 6 works in that web view is not verified: Monaco's README answers "Is the editor supported in mobile browsers or mobile web app frameworks?" with "No.", CodeMirror's home page lists "Mobile Support" (`monaco_README.md:104` and `cm_home.txt:11` under `references/snapshots/2026-12-24/stack-options/`), and nothing was run on a phone.
- A browser on a phone still gets the web interface from the Host, so that interface has to work on a narrow touch screen too.
