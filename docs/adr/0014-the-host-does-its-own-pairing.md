# The Host does its own Pairing

The Host issues and revokes access itself, regardless of how a device connects: a one-time Pairing Link becomes revocable access for that device. Tailscale or a local network is only a route to the Host, never access on its own, because DM Bench must work without Tailscale and a shared tailnet exposes the machine to other users.

## Considered Options

- **Trusting the tailnet**: rejected. Machines without Tailscale still need Host Pairing, and anyone on a shared tailnet could run commands as the Host's user.

## Consequences

- Every Client request is checked against that Client's access — including the Window, which is not exempt just for living on the Host machine (ADR 0005); the Shell hands it its access at start because other local processes can reach loopback too.
- Any access level that allows running a Harness allows OS-user command execution, so narrower levels limit mistakes rather than acting as a security boundary.
