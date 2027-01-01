# A Session Position names a number and the Host start that wrote it

A Client resumes a Session using a Session Position: the last change number it holds plus the Host start that wrote it. Each List of Changes entry (ADR 0020) records its writing Host start, and the Host accepts a Session Position only when it still holds that exact number written by that start; otherwise it sends a fresh newest part (ADR 0019). This lets Clients survive ordinary restarts while catching restored backups that reuse change numbers.

## Considered Options

- **T3 Code's global high-watermark check per start**: incompatible with per-Session numbering (ADR 0020).
- **Orca's persistent per-Session epoch id**: rejected because once a restored Session grows past a Client's number, nothing distinguishes the two histories.

## Consequences

- The Host's exact `(number, hostStart)` check is DM Bench's own (found in neither app; not yet built or run).
- Any Session Position missing a Host start is refused (unlike T3 Code's legacy-Client allowance).
- Correctness requires that a deleted Session's id is never reused (`deleted_sessions`).
