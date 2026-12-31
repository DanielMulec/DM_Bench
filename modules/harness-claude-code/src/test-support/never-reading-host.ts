import { runKillableHost } from "@dm-bench/core/test-killable-host";
import { Effect, Stream } from "effect";

import type { AgentSdk } from "../host.ts";
import { replayRecording } from "../recordings.ts";
import { adapterWithoutTrust } from "./adapters.ts";

const played = replayRecording("plain-text-answer");

const runsAndNeverReadsItsPrompt: AgentSdk = {
  ...played,
  query: (params) =>
    Effect.map(played.query(params), (running) => ({ ...running, messages: Stream.never })),
};

runKillableHost(() => adapterWithoutTrust(runsAndNeverReadsItsPrompt));
