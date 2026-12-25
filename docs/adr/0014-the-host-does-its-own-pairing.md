# The Host does its own Pairing

The Host gives access itself, whichever way a device reaches it: a one-time Pairing Link becomes access for that one device, which the Host can revoke. Tailscale or a local network is a route to the Host and never access by itself. We chose this because DM Bench has to work where there is no Tailscale, and because a tailnet can be shared with other people.

## Considered Options

- **Trusting the tailnet**, so a device on the user's Tailscale network needs no Pairing: rejected. A machine without Tailscale needs the Host's own Pairing anyway, and on a shared tailnet everyone could run commands as the user.

## Consequences

- The Host carries out a Client's request only when that Client has access, and checks each request against what the access allows. Getting access is the one thing a Client does without it: the Window gets its from the Shell, and a later device exchanges a Pairing Link for it.
- The Window has full control. From the first Remote on, a Remote can be given less than full control, as in T3 Code and Orca, and which narrower kinds exist is designed then. This consequence first read "Only full control exists for now"; Daniel changed it on 25 December 2026, in [Which decisions on the Host and its Clients that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/29). An access level that still allows running a Harness allows running commands as the Host's user, so such a level limits mistakes and is not a security boundary. T3 Code says of its own scopes that the two for terminals and agents "already grant OS-user execution" (`references/t3code/docs/internals/04_environment-auth.md:17-18`, read), and Orca says its pairing "is not an enterprise read-only or per-repository sandbox" (`references/orca/docs/site/content/docs/mobile.mdx:71`, read).
- The Window is not exempt, although it is on the Host machine (ADR 0005): the Shell hands it its access at start, with no step for the user. Being on the Host machine is not proof of who a Client is: other programs on that machine can reach a local port too. Whether a web page in a browser can was not looked up.
- How a Pairing Link is exchanged for access is designed when the Remotes are built. In vertical slice 1 the Host is reachable only from its own machine.
