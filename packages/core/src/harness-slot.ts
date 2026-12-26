/**
 * The Slot for a Harness Adapter on the Host, filled by what the program's list registers.
 */
import { Context } from "effect";
import type { Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";

export class HarnessSlot extends Context.Service<
  HarnessSlot,
  Option.Option<{ readonly id: string; readonly adapter: HarnessAdapter }>
>()("dm-bench/core/HarnessSlot") {}
