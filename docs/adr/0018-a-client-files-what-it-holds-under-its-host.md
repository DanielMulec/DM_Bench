# A Client files what it holds under its Host from the first vertical slice

A Client can use several Hosts, and everything it holds about a Project or a Session is filed under the Host it came from: the Host's id together with the item's id. This holds from vertical slice 1 on, although vertical slice 1 has one Host. The list of Hosts and the screen for adding one are built with the first Remote. We chose it because T3 Code and Orca both let one Client use several Hosts, and because the Host on the same machine is then one more entry in that list, as the Window is one more Client (ADR 0005). T3 Code keys its Clients' state this way (`references/t3code/packages/client-runtime/src/environment/scoped.ts:24-27`, read, not run).

## Considered Options

- **Nothing built for several Hosts until a second Host exists**: we decided this first, as a consequence of ADR 0005 ("Nothing else is built for a Client that knows several Hosts"), and dropped it on 25 December 2026. Both apps built several Hosts in one Client. Adding the Host to every key later would mean rewriting the Client's state; that cost is our own inference and was not read in either app.
- **The Host on the same machine as a case of its own**, as Orca's Window has it (`references/orca/src/renderer/src/runtime/rpc/targets/runtime-client-target.ts:14-20`, read, not run): rejected. It gives the Window a path the other Clients do not have, which ADR 0005 rules out.
