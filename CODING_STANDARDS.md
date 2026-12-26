# Coding standards

Judgement calls for review. Anything mechanical belongs in a lint rule, an import rule or a test in `pnpm check`.

## Lifecycle

- A process, fiber or scope is tracked from the moment it starts, not once it reports ready, so a stop during its start still ends it.
- Every stop is bounded: it waits a limited time, then kills, including what the child itself started.
- Work that must finish once begun (a save that took its changes, a Turn whose message is saved) runs uninterruptibly or in a scope of its own, never in the fiber of whoever asked for it.
- Cover stop and interruption paths with tests.

## Whose words

- Text the interface shows comes from `texts`; a detail the Host or a Harness reported is shown as that detail, beside DM Bench's own words.
- A field that carries a Harness's words holds that Harness's text or nothing; DM Bench's own diagnosis goes to the log.

## Edges

- Input from outside the process (command-line switches, wire messages, ids, a child's output) is checked where it enters, by a Schema where it has a shape, and refused there whole.
