import { NodeFileSystem } from "@effect/platform-node";
import { Clock, Effect, Layer, Option } from "effect";
import { join } from "node:path";

import { BenchSettingsStore } from "../bench-settings.ts";
import { Database } from "../database/database.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import { HarnessSlot } from "../harness-slot.ts";
import { coreMigrations, databaseFileName } from "../host.ts";
import { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import { Projects } from "../projects.ts";
import { Receipts } from "../receipts.ts";
import { Sending } from "../sending.ts";
import { SessionRecords } from "../session-records.ts";
import { Settings } from "../settings.ts";
import { Snapshots } from "../snapshots.ts";
import { StoredImages } from "../stored-images.ts";
import { newRequestId } from "./client-requests.ts";

/** What a test puts around the Host's services, as to hold a step of one, and what its Modules add. */
export interface Around {
  readonly receipts?: (receipts: Receipts["Service"]) => Receipts["Service"];
  readonly records?: (records: SessionRecords["Service"]) => SessionRecords["Service"];
  readonly database?: (file: string) => ReturnType<typeof Database.layer>;
  readonly owedWork?: ReadonlyArray<OwedWorkKind>;
  readonly settings?: (settings: BenchSettingsStore["Service"]) => BenchSettingsStore["Service"];
  readonly list?: (list: OwedWork["Service"]) => OwedWork["Service"];
}

const asItIs = <A>(service: A): A => service;

/** What Sending stands on, as the Host builds it. */
export const servicesUnderSending = (
  adapter: HarnessAdapter,
  dataFolder: string,
  {
    database = (file) => Database.layer(file, coreMigrations),
    list = asItIs,
    owedWork = [],
    receipts = asItIs,
    records = asItIs,
    settings = asItIs,
  }: Around = {},
) =>
  Layer.effect(BenchSettingsStore, Effect.map(BenchSettingsStore, settings)).pipe(
    Layer.provide(BenchSettingsStore.layer),
    Layer.provideMerge(Snapshots.layer(dataFolder)),
    Layer.provideMerge(StoredImages.layer(dataFolder)),
    Layer.provideMerge(Settings.layer),
    Layer.provideMerge(
      Layer.effect(SessionRecords, Effect.map(SessionRecords, records)).pipe(
        Layer.provide(SessionRecords.layer),
      ),
    ),
    Layer.provideMerge(
      Layer.effect(OwedWork, Effect.map(OwedWork, list)).pipe(
        Layer.provide(
          Layer.unwrap(Effect.map(Clock.currentTimeMillis, (now) => OwedWork.layer(owedWork, now))),
        ),
      ),
    ),
    Layer.provideMerge(Projects.layer),
    Layer.provideMerge(
      Layer.effect(Receipts, Effect.map(Receipts, receipts)).pipe(Layer.provide(Receipts.layer)),
    ),
    Layer.provideMerge(database(join(dataFolder, databaseFileName))),
    Layer.provideMerge(
      Layer.succeed(HarnessSlot)(Option.some({ id: "warm", adapter, readyWait: () => null })),
    ),
    // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the Host's own file system (host.ts)
    Layer.provide(NodeFileSystem.layer),
  );

/** Sending and what it stands on, as the Host builds them, with no connection before them. */
export const servicesOn = (...under: Parameters<typeof servicesUnderSending>) =>
  Sending.layer.pipe(Layer.provideMerge(servicesUnderSending(...under)));

export const startedSession = Effect.gen(function* () {
  const projects = yield* Projects;
  const project = yield* projects.forFolder(newRequestId(), "/Users/someone/code/app");
  return (yield* projects.startSession(newRequestId(), project.id)).id;
});
