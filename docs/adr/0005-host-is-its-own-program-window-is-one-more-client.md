# The Host is its own program, and the Window is one more Client

The Host is a program of its own that runs the Harnesses and holds everything shared. Every Client reaches it over one connection, the Window on the same machine included, and no Client has a private path for anything about a Project, a Session or a Harness. We chose this because the phone and the browser come after the Window and must not end up on a second, weaker path. T3 Code is built this way. Orca keeps the host logic inside its desktop app and gives the window channels of its own, and it recorded a bug from that: a phone saw no terminal output, because the output reached the window and not the path that feeds phones.

The Host also does its own Pairing, whichever way a device reaches it. Tailscale or a local network is a route to the Host and never access by itself. A one-time Pairing Link becomes access for that one device, which the Host can revoke.

## Considered Options

- **The host logic inside the desktop app, called directly by the window**, as Orca does: less to build for a first slice that has only a Window, rejected for the reason above. Orca now needs a CI check to keep its host logic free of Electron and is moving window-owned state into the host.
- **A mirrored screen**, one reading of the vision's "everything that happens on the phone also happens on the MacBook": rejected. The Host would have to track what each screen shows, and two devices could not look at different Sessions. We read the sentence as shared state: what one Client does is done on the Host and shows live in every other Client.
- **Trusting the tailnet**, so a device on the user's Tailscale network needs no Pairing: rejected. A machine without Tailscale needs the Host's own Pairing anyway, and on a shared tailnet everyone could run commands as the user.

## Consequences

- Only the Host changes shared state. A Client sends a request and shows what the Host reports back, for its own requests too. A request sent again after a reconnect is carried out once.
- The Window is not exempt from access. The app hands it its access at start, with no step for the user, and the Host accepts no connection without access, also from its own machine: a local port is open to every program on that machine and to any web page in a browser. Until Remotes exist the Host is reachable only from its own machine.
- A channel between the Window and the app around it carries only what exists on the Host machine alone, such as a folder picker or window controls.
- A device keeps three things: text typed and not sent, which Session is open, and its own look. Whatever else it stores is a copy that the Host's version replaces.
- The first answer to a Harness Request wins. The Host records which Client sent each message and each answer.
- Every request is checked against what the Client's access allows. Only full control exists for now. Whoever may run a Harness can run commands as the Host's user, so a narrower level later limits mistakes and cannot hold back someone determined. T3 Code and Orca both say this of their own permissions.
- The app starts the Host and stops it on quit, and closing the Window stops neither. The Host never depends on a Window, so running it alone as a background service is a later addition.
- A Host and a Client can be of different versions. The connection carries a version, and its messages are only ever extended.
- Every Project and Session belongs to one Host, with ids that cannot collide between Hosts. Nothing else is built for a Client that knows several Hosts.
