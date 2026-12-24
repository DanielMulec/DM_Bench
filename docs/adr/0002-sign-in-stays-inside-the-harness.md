# Sign-in stays inside the harness

DM Bench runs each vendor's unmodified harness and never handles sign-in or credentials: the user signs in inside Claude Code, Antigravity, Codex or Pi itself, and DM Bench uses whatever the harness is signed in with. This is what lets people use the subscriptions they already have, and it is the footing T3 Code and Orca stand on.

It applies to Daniel's own use and to DM Bench shared as an open-source app that people run on their own machines. We ask no vendor for approval now. Anything commercial or hosted, such as organisations or a paid service, is looked at again when it comes up.

## Considered Options

- **API keys only**: the route Anthropic's own pages point developers to ("Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication", `references/snapshots/2026-12-24/claude-code-control/legal-and-compliance.md:63`). What Google and OpenAI state about API-key use was not looked up. Rejected because the vision rests on using the subscription a user already pays for.
- **DM Bench offers the vendor's sign-in itself**: rejected. Anthropic, Google and OpenAI each restrict a third-party app handling their sign-in or credentials.

## Consequences

- Daniel accepts a risk the sources do not remove. Anthropic states that nothing prevents a user from signing in to the unmodified Claude Code binary with their own subscription. It also states that, unless previously approved, third-party developers may not offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. No Anthropic text names a local app that starts the user's own Claude Code. The quotes and their sources are in the research linked from the ticket "What the vendors' sign-in terms let DM Bench do".
- If a vendor enforces against subscription use, that harness needs an API key instead. DM Bench keeps working either way, because sign-in is the harness's business.
- A Harness Adapter never reads, stores or forwards a credential, and DM Bench never modifies a harness binary or removes one of its sign-in methods.
