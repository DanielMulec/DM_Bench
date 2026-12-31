import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option } from "effect";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { SessionId, TurnId } from "../shapes.ts";
import { Snapshots } from "../snapshots.ts";
import { repositoryWithAGitThatHangs } from "../test-support/hanging-git.ts";
import { throwawayDataFolder } from "../test-support/warm-streams.ts";

describe("the Snapshot after a Turn", () => {
  it.live("is told once its ref stands, and no later capture replaces it", () =>
    Effect.gen(function* () {
      const repository = yield* repositoryWithAGitThatHangs("never-run");
      const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
      const turn = {
        folder: repository.folder,
        sessionId: SessionId.make(randomUUID()),
        turnId: TurnId.make(randomUUID()),
      };
      yield* Effect.gen(function* () {
        const snapshots = yield* Snapshots;
        const capture = snapshots.captureSecond(turn, Effect.succeed(true), () => Effect.void);
        const atFirst = yield* snapshots.secondStanding(turn);
        const taken = yield* capture;
        const refs = repository.refsWithCommits();
        writeFileSync(join(repository.folder, "later.txt"), "later\n");

        const again = yield* Effect.exit(capture);

        assert.isTrue(Option.isNone(atFirst));
        assert.isTrue(Option.isSome(taken));
        assert.isTrue(Exit.isFailure(again));
        assert.lengthOf(refs, 1);
        assert.deepStrictEqual(repository.refsWithCommits(), refs);
        assert.deepStrictEqual(yield* snapshots.secondStanding(turn), taken);
      }).pipe(Effect.provideContext(context));
    }),
  );
});
