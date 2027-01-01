# A fault is caught where it shows

Every major surface of the interface sits behind a fault boundary, and a part of the Host that fails takes neither the Host nor a running Turn with it. In the interface that means the sidebar, the main area with the session view, the diff panel and each later panel or heavy card sit behind one reusable fault boundary, `ErrorBoundary` in `@dm-bench/ui`. A surface that throws while it draws, or whose Module is switched off or unavailable, shows a soft message in its own place, with Retry and Close where they make sense; the rest of DM Bench keeps running, and so does every Session with a running Turn. On the Host, a part that fails is kept from the rest: it does not take the Host down and does not hold up a running Turn. Daniel decided this on 27 December 2026 in [issue #64](https://github.com/DanielMulec/DM_Bench/issues/64), alongside the Module import rule in ADR 0031. The vision asks that a part that fails or is changed cannot break another.

## Considered Options

- **No fault boundary of its own**: rejected. A failure in one panel, or in one part of the Host, would reach the rest of the interface or take the Host or a running Turn down with it. Import rules at build time say nothing about a part that fails while DM Bench runs.
- **One fault boundary around the whole interface**: rejected. It would replace the whole Window instead of the surface that failed, losing the sidebar and every running Session view.

## Consequences

- A fault in one surface stays local, and a Module can be switched off without breaking the others (ADR 0031).
- What T3 Code and Orca do to catch a fault in one part of their interface was not read for this decision.
