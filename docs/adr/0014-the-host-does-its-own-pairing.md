# The Host does its own Pairing

The Host gives access itself, whichever way a device reaches it: a one-time Pairing Link becomes access for that one device, which the Host can revoke. Tailscale or a local network is a route to the Host and never access by itself. We chose this because DM Bench has to work where there is no Tailscale, and because a tailnet can be shared with other people.

## Considered Options

- **Trusting the tailnet**, so a device on the user's Tailscale network needs no Pairing: rejected. A machine without Tailscale needs the Host's own Pairing anyway, and on a shared tailnet everyone could run commands as the user.

## Consequences

- The Window is not exempt, although it is on the Host machine (ADR 0005). The Shell hands it its access at start, with no step for the user, and the Host accepts no connection without access, also from its own machine: a local port is open to every program on that machine and to any web page in a browser. Until Remotes exist the Host is reachable only from its own machine.
- Every request is checked against what the Client's access allows. Only full control exists for now. Whoever may run a Harness can run commands as the Host's user, so a narrower level later limits mistakes and cannot hold back someone determined. T3 Code and Orca both say this of their own permissions.
