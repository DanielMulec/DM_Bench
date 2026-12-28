import { Context } from "effect";
import type { Effect, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";

/** The Harness Adapter in the Slot, under its Module's id. */
export interface SlotFilling {
  readonly id: string;
  readonly adapter: HarnessAdapter;
  /**
   * The wait for the Host's first capture of the login shell before the Harness may start a Turn,
   * or null once none is left.
   */
  readonly readyWait: () => Effect.Effect<void> | null;
}

/** The Slot for a Harness Adapter on the Host, filled by what the program's list registers. */
export class HarnessSlot extends Context.Service<HarnessSlot, Option.Option<SlotFilling>>()(
  "dm-bench/core/HarnessSlot",
) {}
