# Coding standards

Judgement calls for review. Anything mechanical belongs in a lint rule, an import rule or a test in `pnpm check`.

## Lifecycle

- A process, fiber or scope is tracked from the moment it starts, not once it reports ready, so a stop during its start still ends it.
- Every wait on another process is bounded: a stop waits a limited time, then kills, including what the child itself started; a call or answer the Harness may never give (a mode change, the start-up answer, an interrupt) is given up at its limit, and a stop never waits behind one.
- Work that must finish once begun (a save that took its changes, a Turn whose message is saved) runs uninterruptibly or in a scope of its own, never in the fiber of whoever asked for it.
- Cover stop and interruption paths with tests.

## Races

- A check and the change it allows read one state, under the lock or permit that orders the changes; a check made earlier (at the Host, before a Harness Request opens, before a Turn ends) is made again there. A test covers each interleaving that can happen, through the real connection and Harness Adapter.
- A change writes only the fields it names, onto the state read under that lock.

## Whose words

- Text the interface shows comes from `texts`; a detail the Host or a Harness reported is shown as that detail, beside DM Bench's own words.
- A field that carries a Harness's words holds that Harness's text or nothing; DM Bench's own diagnosis goes to the log.

## Edges

- Input from outside the process (command-line switches, wire messages, ids, a child's output) is checked where it enters, by a Schema where it has a shape, and refused there whole.
