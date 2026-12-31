import { Effect, Stream } from "effect";

import type { HarnessAdapter, HarnessReport, TurnStart } from "../harness-contract.ts";
import type { HostModule } from "../host.ts";
import { continuationPieces, messageOf } from "../sending/continuation-pieces.ts";
import type { SessionId, WholeSession } from "../shapes.ts";
import { inDatabase } from "./client-requests.ts";
import { adapterWith } from "./queues.ts";
import { endsOf } from "./warm-streams.ts";
import type { WarmAdapterFixture } from "./warm-streams.ts";

/** What DM Bench hands the Harness to go on with a cut Turn, without and with Background Tasks cut. */
export const goOn = messageOf({ tasksEnded: false });
export const goOnWithoutTheTasks = messageOf({ tasksEnded: true });

const isGoOn = ({ message }: Pick<TurnStart, "message">) =>
  message.text === goOn || message.text === goOnWithoutTheTasks;

interface GoingOn {
  readonly module: HostModule;
  /** Each start that DM Bench's own message made, as the Harness Adapter was handed it. */
  readonly asked: ReadonlyArray<TurnStart>;
}

/**
 * The stand-in with DM Bench's own message taken as one of the texts it knows, such as `worksOn`, or
 * answered with the reports given, after which its stream ends.
 */
export const goingOn = (
  fixture: WarmAdapterFixture,
  as: string | ((start: TurnStart) => string | ReadonlyArray<HarnessReport>),
  changed: Partial<HarnessAdapter> = {},
): GoingOn => {
  const { runTurn } = fixture.module.harnessAdapter();
  const asked = new Array<TurnStart>();
  const { module } = adapterWith(fixture, {
    ...changed,
    runTurn: (start, inputs) => {
      if (!isGoOn(start)) {
        return runTurn(start, inputs);
      }
      asked.push(start);
      const taken = typeof as === "string" ? as : as(start);
      return typeof taken === "string"
        ? runTurn({ ...start, message: { ...start.message, text: taken } }, inputs)
        : { reports: Stream.fromIterable(taken), takesTurn: () => Effect.succeed(false) };
    },
  });
  return { module, asked };
};

export const askedIn = ({ items }: WholeSession) =>
  items.flatMap(({ content }) => (content._tag === "ContinuationMessage" ? [content.text] : []));

/** The ends of the Session's Turns, those that DM Bench's own message started marked as such. */
export const endsWithContinuations = (whole: WholeSession) => {
  const goingOnTurns = new Set(
    whole.items.flatMap(({ content, turnId }) =>
      content._tag === "ContinuationMessage" ? [turnId] : [],
    ),
  );
  return endsOf(whole).map((end, at) =>
    goingOnTurns.has(whole.turns[at]?.id ?? null) ? `goes on: ${end}` : end,
  );
};

interface OwedContinuation {
  readonly piece: string;
  readonly turn: string | null;
  readonly later: number | null;
  readonly tries: number;
  readonly availableAt: number | null;
}

export const continuationsOwed = (dataFolder: string, sessionId: SessionId) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare(
        `SELECT piece, piece ->> '$.turn' AS turn, piece ->> '$.later' AS later, tries,
           available_at AS availableAt
         FROM owed_work WHERE session_id = ? AND kind = ?`,
      )
      .all(sessionId, continuationPieces.name)
      .map(({ availableAt, later, piece, tries, turn }): OwedContinuation => ({
        piece: String(piece),
        turn: turn === null ? null : String(turn),
        later: later === null ? null : Number(later),
        tries: Number(tries),
        availableAt: availableAt === null ? null : Number(availableAt),
      })),
  );

export const isOwed = (dataFolder: string, sessionId: SessionId) =>
  continuationsOwed(dataFolder, sessionId).length > 0;

/** Puts a continuation on the Session's list, as a crash can leave one there. */
export const putBackOnTheList = (dataFolder: string, sessionId: SessionId, piece: string) =>
  inDatabase(dataFolder, (db) =>
    db
      .prepare("INSERT INTO owed_work (session_id, kind, piece) VALUES (?, ?, ?)")
      .run(sessionId, continuationPieces.name, piece),
  );
