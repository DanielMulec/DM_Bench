# A Harness's credentials never pass through DM Bench

DM Bench drives each vendor's unmodified Harness using whatever that Harness is signed in with, so users keep their existing subscriptions. A Harness Adapter never reads, stores, or forwards a credential. Both T3 Code and Orca read or store credentials for select features, but `VISION.md` rules that out completely.

## Considered Options

- **Never even starting the Harness's login program** (dropped ADR 0002): rejected. Launching the unmodified login CLI leaves credentials inside the Harness, and both apps do it.
- **Reading tokens for features** (Orca usage, T3 Code reset credits) **or offering a DM Bench sign-in** (T3 Code optional ChatGPT OAuth): rejected by the vision boundary and Anthropic's terms against intermediating credentials.
- **API keys only**: rejected because the vision relies on existing user subscriptions.

## Consequences

- DM Bench may start a Harness's own login program (`claude auth login`, etc.), because credentials still never pass through DM Bench; policy snapshot context lives in [issue #17](https://github.com/DanielMulec/DM_Bench/issues/17).
- DM Bench shows only usage the Harness reports itself, giving up inactive-account usage, reset credits, and account switching by copying logins.
- Environment inheritance and keeping env values out of logs and storage are governed by ADR 0036.
