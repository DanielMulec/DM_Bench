import { Console, Duration, Effect } from "effect";
import { writeSync } from "node:fs";

import type { HostModule } from "../host.ts";
import { goingOn } from "./continuations.ts";
import { runKillableHost, tellTheTest } from "./host-process.ts";
import type { StandsStill } from "./host-process.ts";
import { adapterWith } from "./queues.ts";
import { breaksUnread, takenInSilence, warmAdapterFixture, worksOn } from "./warm-streams.ts";

const tellAtOnce = (told: Parameters<typeof tellTheTest>[0]) => {
  writeSync(process.stdout.fd, `${tellTheTest(told)}\n`);
};

const stopTheProcessWhereItIs = Effect.sync(() => {
  tellAtOnce({ _tag: "ReplacementWaits" });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});

const stoppingAtTheSecondStream = (): HostModule => {
  const { id, harnessAdapter } = warmAdapterFixture().module;
  let streams = 0;
  const recordTrustBeforeEachStreamStarts = () =>
    Effect.suspend(() => {
      streams += 1;
      return streams === 1 ? Effect.void : stopTheProcessWhereItIs;
    });
  return {
    id,
    harnessAdapter: () => ({ ...harnessAdapter(), recordTrust: recordTrustBeforeEachStreamStarts }),
  };
};

const namingNothing = { nameConversation: () => Effect.never, namesOnStream: true };

const moduleWhere = (still: StandsStill): HostModule => {
  switch (still) {
    case "theProcessAtAReplacement":
      return stoppingAtTheSecondStream();
    case "theNextMessage":
      return warmAdapterFixture("1 hour", () => Effect.succeed(false)).module;
    case "theStreamAsked":
      return warmAdapterFixture(Duration.zero, () =>
        Effect.andThen(Console.log(tellTheTest({ _tag: "StreamAsked" })), Effect.never),
      ).module;
    case "theClock":
      return warmAdapterFixture().module;
    case "theContinuation":
      return goingOn(warmAdapterFixture(), worksOn).module;
    case "whatComesBeforeAStream":
      return adapterWith(warmAdapterFixture(), {
        recordTrust: () =>
          Effect.andThen(Console.log(tellTheTest({ _tag: "TrustAsked" })), Effect.never),
      }).module;
    case "theContinuationTakenInSilence":
      return goingOn(warmAdapterFixture(), () => {
        tellAtOnce({ _tag: "ContinuationHanded" });
        return takenInSilence;
      }).module;
    case "theContinuationNeverRead":
      return goingOn(warmAdapterFixture(), breaksUnread).module;
    case "theTitles":
      return warmAdapterFixture(undefined, undefined, {
        makeTitle: () =>
          Effect.andThen(Console.log(tellTheTest({ _tag: "TitleAsked" })), Effect.never),
        nameConversation: () => Effect.never,
        namesOnStream: true,
      }).module;
    case "theStreamAsItEnds":
      return warmAdapterFixture("1 hour", undefined, namingNothing).module;
    case "nothingAndNamesAreRefused": {
      const fixture = warmAdapterFixture(undefined, undefined, namingNothing);
      fixture.answerNames("refused");
      return fixture.module;
    }
  }
};

runKillableHost(moduleWhere);
