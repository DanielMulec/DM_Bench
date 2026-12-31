import { runKillableHost } from "@dm-bench/core/test-killable-host";

import { adapterWithoutTrust, withoutTitles } from "./adapters.ts";
import { askingInTheSecondTurn } from "./asking-in-the-second-turn.ts";

runKillableHost(() => adapterWithoutTrust(askingInTheSecondTurn(), withoutTitles));
