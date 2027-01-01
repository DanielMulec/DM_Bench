import { Clock, Deferred, Effect, Equal, FiberSet, Option, Ref, Semaphore } from "effect";

import type { HarnessAnswer } from "../harness-contract.ts";
import { HarnessSlot } from "../harness-slot.ts";
import { recordProjectTrust } from "../project-trust.ts";
import { Projects } from "../projects.ts";
import type { SlashCommand } from "../shapes.ts";
import { nothingKept } from "./declarations.ts";
import type { KeptInFolder } from "./declarations.ts";
import { SlashCommandAges } from "./slash-command-ages.ts";
import type { Asking, Generation } from "./slash-command-ages.ts";

export const makeFolderDeclarations = Effect.fnUntraced(function* (
  inOrder: Semaphore.Semaphore,
  tell: (folder: string, kept: KeptInFolder) => Effect.Effect<unknown>,
) {
  const slot = yield* HarnessSlot;
  const projects = yield* Projects;
  const kept = yield* Ref.make<ReadonlyMap<string, KeptInFolder>>(new Map());
  const askings = yield* FiberSet.make<void>();
  const refreshes = yield* FiberSet.make<void>();
  const permits = new Map<string, Semaphore.Semaphore>();
  const asked = new Map<string, Deferred.Deferred<void>>();
  const ages = new SlashCommandAges();

  const keptIn = (folder: Option.Option<string>) =>
    Effect.map(Ref.get(kept), (all) =>
      Option.match(folder, {
        onNone: () => nothingKept,
        onSome: (path) => all.get(path) ?? nothingKept,
      }),
    );

  const keep = (
    folder: string,
    next: (before: KeptInFolder, now: number) => KeptInFolder | undefined,
  ) =>
    inOrder.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          const all = yield* Ref.get(kept);
          const now = yield* Clock.currentTimeMillis;
          const changed = next(all.get(folder) ?? nothingKept, now);
          if (changed === undefined) {
            return;
          }
          yield* Ref.set(kept, new Map(all).set(folder, changed));
          yield* tell(folder, changed);
          const waitedFor = asked.get(folder);
          if (waitedFor !== undefined && Option.isSome(changed.answer)) {
            yield* Deferred.succeed(waitedFor, undefined);
          }
        }),
      ),
    );

  const keepAsked = (
    folder: string,
    asking: Asking,
    takes: "everything" | "slashCommands",
    given: HarnessAnswer,
  ) =>
    keep(folder, (before, now) => {
      const answer =
        takes === "everything" ? Option.orElseSome(before.answer, () => given) : before.answer;
      const listed = ages.answered(folder, asking, now) ? given : before;
      const same =
        answer === before.answer && Equal.equals(listed.slashCommands, before.slashCommands);
      return same ? undefined : { answer, slashCommands: listed.slashCommands };
    });

  const answered = (folder: string, answer: HarnessAnswer, startedIn: Generation) =>
    keep(folder, (_, now) => {
      ages.reported(folder, startedIn, now);
      return { answer: Option.some(answer), slashCommands: answer.slashCommands };
    });

  const slashCommandsChanged = (
    folder: string,
    slashCommands: ReadonlyArray<SlashCommand>,
    startedIn: Generation,
  ) =>
    keep(folder, ({ answer }, now) => {
      ages.reported(folder, startedIn, now);
      return { answer, slashCommands };
    });

  const onceTheAskingBeforeIsGone = (folder: string, asks: Effect.Effect<void>) => {
    const permit = permits.get(folder) ?? Semaphore.makeUnsafe(1);
    permits.set(folder, permit);
    return permit.withPermit(asks);
  };

  const ask = (folder: string, takes: "everything" | "slashCommands") => {
    const asking = ages.begin(folder);
    const failedUnlessLearned = Effect.map(Clock.currentTimeMillis, (now) => {
      if (ages.counts(folder, asking)) {
        ages.failed(folder, now);
      }
    });
    return Option.match(slot, {
      onNone: () => Effect.void,
      onSome: ({ adapter }) =>
        recordProjectTrust(
          adapter,
          folder,
          (beside) => FiberSet.run(askings, beside),
          projects.projectTrustOn,
        ).pipe(
          Effect.andThen(() => adapter.askDeclarations(folder)),
          Effect.flatMap((answer) =>
            answer === null ? Effect.void : keepAsked(folder, asking, takes, answer),
          ),
        ),
    }).pipe(
      (asks) => onceTheAskingBeforeIsGone(folder, asks),
      Effect.ensuring(failedUnlessLearned),
    );
  };

  const askOnce = (folder: string) =>
    Effect.suspend(() => {
      const before = asked.get(folder);
      if (before !== undefined) {
        return Effect.succeed(before);
      }
      const done = Deferred.makeUnsafe<void>();
      asked.set(folder, done);
      return Effect.as(
        FiberSet.run(
          askings,
          Effect.ensuring(ask(folder, "everything"), Deferred.succeed(done, undefined)),
        ),
        done,
      );
    }).pipe(Effect.uninterruptible);

  const refreshSlashCommands = (folder: string) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      ages.mayAsk(folder, now)
        ? Effect.asVoid(FiberSet.run(refreshes, ask(folder, "slashCommands")))
        : Effect.void,
    ).pipe(Effect.uninterruptible);

  const forgetSlashCommands = Effect.sync(() => {
    ages.forgetAll();
    for (const refresh of refreshes) {
      refresh.interruptUnsafe();
    }
  });

  const ensureAnswer = (folder: string) =>
    inOrder
      .withPermit(
        Effect.flatMap(keptIn(Option.some(folder)), ({ answer }) =>
          Option.isSome(answer)
            ? Effect.succeed(Effect.void)
            : Effect.map(askOnce(folder), Deferred.await),
        ),
      )
      .pipe(Effect.flatten);

  return {
    keptIn,
    answered,
    slashCommandsChanged,
    askOnce,
    ensureAnswer,
    refreshSlashCommands,
    forgetSlashCommands,
    generation: Effect.sync(() => ages.generation),
  };
});
