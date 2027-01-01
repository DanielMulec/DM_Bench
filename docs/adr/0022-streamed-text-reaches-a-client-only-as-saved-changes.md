# Streamed text reaches a Client only as saved changes

While a Harness streams text, the Host persists it in short intervals as ordinary numbered changes in the List of Changes (ADR 0020), matching T3 Code. Clients receive text only from these saves, so the UI reflects the Session Record and connecting mid-answer requires no second in-memory source.

## Considered Options

- **Ephemeral live text beside numbered changes with rarer saves** (Orca): rejected. It reduces writes, but a Client connecting mid-Turn must reconcile both the saved row and newer in-memory text.

## Consequences

- More writes occur during streaming, which also means reconnecting Clients fall back to a fresh newest part (ADR 0019) more often during long answers.
- Live Clients may still receive only the appended delta while away Clients fetch the current row.
