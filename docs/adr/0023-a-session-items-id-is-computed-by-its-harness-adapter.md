# A Session Item's id is computed by its Harness Adapter

The id of a Harness-reported Session Item is owned by DM Bench and computed deterministically by the Harness Adapter from Harness fields including the Harness Conversation, unique within the Session; the Harness's raw id is stored alongside as an optional reference. Both T3 Code and Orca compute item ids because native Harness ids can be absent or unstable (for example, Codex renumbers item ids on resume).

## Considered Options

- **Using the Harness's raw id as identity**: dropped on 26 December 2026 because native ids are unstable or missing.
- **Random ids with the raw id as reference**: rejected because neither app does this and restart deduplication would fall back to matching raw ids.
- **Ids without the Harness Conversation** (global key): rejected because native ids are not globally unique across conversations.

## Consequences

- No code outside a Harness Adapter parses a Session Item id (unlike both apps in a few places), upholding ADR 0003.
- When a Harness provides no usable identifier, the adapter generates a random id and repeats cannot be deduplicated.
- Non-Harness items get their ids elsewhere (user messages use the Client-made id).
