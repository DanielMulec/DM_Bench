import { NodeRuntime } from "@effect/platform-node";
import { DateTime, Effect } from "effect";

import { agentSdk } from "../src/host.ts";
import { recordingThrough } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { cutTask, liveContinuation } from "./continuation-journey.ts";
import { cheapPicks, tellWhatToRemove, watchPlans } from "./journey.ts";
import { writeRecording } from "./write-recording.ts";

const program = Effect.gen(function* () {
  const entries: Array<Entry> = [];
  const plansWritten = watchPlans();
  const { workingFolder } = yield* Effect.scoped(
    liveContinuation(recordingThrough(agentSdk, entries), "quit"),
  );
  const about = {
    made: DateTime.formatIsoDate(yield* DateTime.now),
    messages: [cutTask],
    picks: cheapPicks,
    projectTrust: "off",
    restarted: "the Host, stopped cleanly while the first Turn's command ran, and started again",
  };
  yield* writeRecording({ name: "continued-turn", about, entries, workingFolder });
  yield* tellWhatToRemove({ plans: plansWritten(), taskLists: [] });
});

NodeRuntime.runMain(program);
