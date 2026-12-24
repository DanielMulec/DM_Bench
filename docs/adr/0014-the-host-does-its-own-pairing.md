# The Host does its own Pairing

The Host gives access itself, whichever way a device reaches it: a one-time Pairing Link becomes access for that one device, which the Host can revoke. Tailscale or a local network is a route to the Host and never access by itself. We chose this because DM Bench has to work where there is no Tailscale, and because a tailnet can be shared with other people.

## Considered Options

- **Trusting the tailnet**, so a device on the user's Tailscale network needs no Pairing: rejected. A machine without Tailscale needs the Host's own Pairing anyway, and on a shared tailnet everyone could run commands as the user.

## Consequences

- Every request of a Client needs access the Host has given, and is checked against what that access allows. Only full control exists for now. Whoever may run a Harness can run commands as the Host's user, so a narrower level later limits mistakes and cannot hold back someone determined. T3 Code says of its own scopes that the two for terminals and agents "already grant OS-user execution" (`references/t3code/docs/internals/04_environment-auth.md:17-18`, read), and Orca says its pairing "is not an enterprise read-only or per-repository sandbox" (`references/orca/docs/site/content/docs/mobile.mdx:71`, read).
- The Window is not exempt, although it is on the Host machine (ADR 0005): the Shell hands it its access at start, with no step for the user. Being on the Host machine is not an identity, because a local port is open to every program on that machine. That a web page in a browser can reach a local port too was not looked up.
- How a Pairing Link is exchanged for access is designed when the Remotes are built. In slice 1 the Host is reachable only from its own machine.
