import { runKillableHost } from "@dm-bench/core/test-killable-host";

import { replayRecording } from "../recordings.ts";
import { adapterWithoutTrust, withoutTitles } from "./adapters.ts";
import { notingAnswers } from "./noted-asks.ts";

runKillableHost((_standsStill, dataFolder) =>
  adapterWithoutTrust(
    notingAnswers(replayRecording("permission-denied"), dataFolder).sdk,
    withoutTitles,
  ),
);
