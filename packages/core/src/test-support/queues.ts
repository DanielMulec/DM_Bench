import { assert } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync, rmSync, writeFileSync, writeSync } from "node:fs";

import type { HostClient } from "../client/connection.ts";
import { followSession } from "../client/session-record.ts";
import type { HarnessAdapter, HarnessAnswer, TurnSettings } from "../harness-contract.ts";
import type { HostModule } from "../host.ts";
import { HarnessOption, modelOption, OptionValue, thinkingLevelOption } from "../shapes.ts";
import type { SessionId, SessionItemId, WholeSession } from "../shapes.ts";
import { newMessageId } from "./client-requests.ts";
import {
  hostOfItsOwn,
  newSession,
  send,
  throwawayDataFolder,
  untilSeen,
  warmAdapterFixture,
  worksOn,
} from "./warm-streams.ts";
import type { WarmAdapterFixture } from "./warm-streams.ts";

/** Sends the message for the user who chose to queue it. */
export const queue = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = newMessageId();
    yield* client.SendMessage({ sessionId, itemId, text, queue: true });
    return itemId;
  });

/** What of a Session these tests look at, as the Host sends it whole or a Client holds it. */
export type Shown = Pick<WholeSession, "items" | "queue" | "turns">;

export const waitingIds = ({ queue }: Shown) => queue.messages.map(({ id }): string => id);

export const waitingIn = ({ queue: { held, messages } }: Shown) => ({
  held,
  texts: messages.map(({ text }) => text),
});

export interface MessageInTheConversation {
  readonly id: SessionItemId;
  readonly text: string;
  readonly queuedAs: string | null;
}

export const messagesIn = (whole: Shown): ReadonlyArray<MessageInTheConversation> =>
  whole.items.flatMap(({ content, id }) =>
    content._tag === "UserMessage" && !content.backInQueue
      ? [{ id, text: content.text, queuedAs: content.queuedAs }]
      : [],
  );

export const textsIn = (whole: Shown) => messagesIn(whole).map(({ text }) => text);

export const itemOpen = (id: SessionItemId) => (whole: Shown) =>
  whole.items.some((item) => item.id === id && item.closing === null);

export const isAnswered = (id: SessionItemId) => (whole: Shown) =>
  whole.items.some((item) => item.id === id && item.closing !== null);

export const openTurnsIn = ({ turns }: Shown) => turns.filter((turn) => turn.end === null).length;

/** Every state of the Session the Host tells a Client from now on, in their order. */
export const following = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told: Array<Shown> = [];
  yield* followSession(client.OpenSession({ sessionId })).pipe(
    Stream.runForEach((shown) => Effect.sync(() => told.push(shown))),
    Effect.forkScoped,
  );
  yield* untilSeen(client, () => told.length > 0);
  return {
    told,
    until: (holds: (shown: Shown) => boolean) =>
      Effect.map(
        untilSeen(client, () => told.some(holds), String(holds)),
        () => told.find(holds) ?? assert.fail("The Session did not come to stand so."),
      ),
  };
});

export const waits = (text: string) => (shown: Shown) => waitingIn(shown).texts.includes(text);

export const endedTurns = (count: number) => (shown: Shown) =>
  shown.turns.length === count && openTurnsIn(shown) === 0;

export const adapterWith = (
  { module }: WarmAdapterFixture,
  changed: Partial<HarnessAdapter>,
): { readonly module: HostModule } => ({
  module: {
    id: module.id,
    harnessAdapter: () => ({ ...module.harnessAdapter(), ...changed }),
  },
});

/** A Session whose Turn runs until the test ends it. */
export const working = Effect.fnUntraced(function* (
  fixture: WarmAdapterFixture = warmAdapterFixture(),
) {
  const dataFolder = yield* throwawayDataFolder;
  const { client, host, stopHost } = yield* hostOfItsOwn(fixture, dataFolder);
  const sessionId = yield* newSession(client);
  yield* send(client, sessionId, worksOn);
  return { client, dataFolder, fixture, host, sessionId, stopHost };
});

export const startedTexts = ({ seen }: Pick<WarmAdapterFixture, "seen">) =>
  seen.startTurns.map(({ message }) => message.text);

export const queueHeld = ({ queue }: Shown) => queue.held;

export const takesOnDefault = ({ picks }: TurnSettings) =>
  Effect.succeed(picks["model"] === undefined);

const oneValue = (id: string, value: string) =>
  new HarnessOption({ id, name: null, values: [new OptionValue({ id: value, name: value })] });

/** Declares the Model "big", which cannot run under Full access, and the thinking level "high". */
export const declaring: HarnessAnswer = {
  slashCommands: [],
  declare: ({ model }) => ({
    options: [oneValue(modelOption, "big"), oneValue(thinkingLevelOption, "high")],
    unsupportedModes: model === "big" ? ["fullAccess"] : [],
  }),
};

export const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** Has a stored image's file hold up whoever reads it, until the test writes it. */
export const readHeldUp = Effect.fnUntraced(function* (file: string) {
  rmSync(file);
  execFileSync("mkfifo", [file], { timeout: 10_000 });
  let written: number | undefined;
  const close = Effect.sync(() => {
    if (written !== undefined) {
      closeSync(written);
      written = undefined;
    }
  });
  yield* Effect.addFinalizer(() => close);
  return {
    // A pipe that nobody reads does not open, with ENXIO: https://man7.org/linux/man-pages/man2/open.2.html
    isRead: () => {
      try {
        written ??= openSync(file, constants.O_WRONLY | constants.O_NONBLOCK);
        return true;
      } catch {
        return false;
      }
    },
    goesOn: Effect.andThen(
      Effect.sync(() => {
        if (written !== undefined) {
          writeSync(written, png);
        }
        rmSync(file);
        writeFileSync(file, png);
      }),
      close,
    ),
  };
});
