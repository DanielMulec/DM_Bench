import { runKillableHost } from "@dm-bench/core/test-killable-host";

import { adapterWithoutTrust, withoutTitles } from "./adapters.ts";
import { askingIn } from "./asking-questions.ts";

runKillableHost(() => adapterWithoutTrust(askingIn("second"), withoutTitles));
