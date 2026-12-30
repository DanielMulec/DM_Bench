import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { SqlSchema } from "effect/sql";
import { createHash } from "node:crypto";

import { Database } from "./database/database.ts";
import { RequestIdUsed } from "./shapes.ts";
import type { ClientRequestId, ProjectId, SessionId, TurnId } from "./shapes.ts";

/** A kind of Client Request, with what its Receipt keeps of an answer and of a refusal. */
export interface RequestKind<A, E> {
  readonly name: string;
  readonly answer: Schema.Codec<A, string>;
  readonly refusal: Schema.Codec<E, string>;
}

export const requestKind = <A, AE, E, EE>(
  name: string,
  answer: Schema.Codec<A, AE>,
  refusal: Schema.Codec<E, EE>,
): RequestKind<A, E> => ({
  name,
  answer: Schema.fromJsonString(Schema.toCodecJson(answer)),
  refusal: Schema.fromJsonString(Schema.toCodecJson(refusal)),
});

/** A Client Request as the Host knows it again by its id. */
export interface ClientRequest<A, E> {
  readonly id: ClientRequestId;
  readonly kind: RequestKind<A, E>;
  readonly of: { readonly sessionId: SessionId } | { readonly projectId: ProjectId | null };
  /** Everything else the request says, as JSON values: under one id it has to stay the same. */
  readonly content: Schema.Json;
  /** Whether the user can lift the refusal's cause: then no Receipt is kept of it. */
  readonly liftable?: (refusal: E) => boolean;
}

/** What the Receipt of an accepted request names, where the request itself does not. */
interface NamedInReceipt {
  /**
   * The Project the request was answered with, as adding a folder is. Without it a Receipt keeps
   * the Project its request named, also one the Host does not have, or none.
   */
  readonly projectId?: ProjectId;
  /** The Turn a Stop meant. */
  readonly turnId?: TurnId;
}

/**
 * Keeps the Receipt of an accepted request. It is run inside the transaction that saves the
 * request's change, so that both are saved or neither, and by itself where nothing changes.
 */
export type KeepReceipt<A> = (answer: A, named?: NamedInReceipt) => Effect.Effect<void>;

const ReceiptRow = Schema.Struct({
  fingerprint: Schema.String,
  outcome: Schema.Literals(["accepted", "refused"]),
  answered: Schema.String,
});

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

const keysInOrder = (_key: string, value: Schema.Json): Schema.Json =>
  isObject(value)
    ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
    : value;

const sessionOf = <A, E>({ of }: ClientRequest<A, E>): SessionId | null =>
  "sessionId" in of ? of.sessionId : null;

const fingerprintOf = <A, E>({ content, kind, of }: ClientRequest<A, E>): string =>
  createHash("sha256")
    .update(JSON.stringify([kind.name, of, content], keysInOrder))
    .digest("hex");

const refuseUsed = (id: ClientRequestId) =>
  new RequestIdUsed({
    requestId: id,
    message: `The id ${id} was used before, by another Client Request.`,
  });

/**
 * The Receipts of the Client Requests, in the Core's database: a Session's are removed with it, a
 * Project's stay for good. The requests are carried out one at a time.
 */
export class Receipts extends Context.Service<
  Receipts,
  {
    /** What the request was answered, if it has a Receipt; fails as it was refused, if it was. */
    readonly answered: <A, E>(
      request: ClientRequest<A, E>,
    ) => Effect.Effect<Option.Option<A>, E | RequestIdUsed>;
    /**
     * Answers a request that has a Receipt from it, and runs `carryOut` for any other. Where that
     * accepts the request, it runs `keep` itself; one it refuses has its refusal kept after it. One
     * of a Session the Host does not have keeps none, as they go with it, and is checked again.
     */
    readonly once: <A, E, B>(
      request: ClientRequest<A, E>,
      carryOut: (keep: KeepReceipt<A>) => Effect.Effect<B, E>,
    ) => Effect.Effect<A | B, E | RequestIdUsed>;
    /**
     * Holds the id for the request from now until the release it answers is run, for one that waits
     * outside its turn or keeps no Receipt: meanwhile another request under the id is refused, and
     * the same one is not. It does not look for a Receipt, which `once` does.
     */
    readonly holdId: <A, E>(
      request: ClientRequest<A, E>,
    ) => Effect.Effect<() => void, RequestIdUsed>;
  }
>()("dm-bench/core/Receipts") {
  static readonly layer = Layer.effect(
    Receipts,
    Effect.gen(function* () {
      const sql = yield* Database;
      const inTurn = yield* Semaphore.make(1);
      const held = new Map<ClientRequestId, { readonly fingerprint: string; holders: number }>();

      const receiptOf = SqlSchema.findOneOption({
        Request: Schema.String,
        Result: ReceiptRow,
        execute: (id) =>
          sql`SELECT fingerprint, outcome, answered FROM receipts WHERE request_id = ${id}`,
      });

      const write = <A, E>(
        request: ClientRequest<A, E>,
        outcome: (typeof ReceiptRow.Type)["outcome"],
        answered: string,
        named: NamedInReceipt = {},
      ) => {
        const { id, kind, of } = request;
        const sessionId = sessionOf(request);
        const projectId = "projectId" in of ? (named.projectId ?? of.projectId) : null;
        return sql`INSERT INTO receipts
              (request_id, session_id, project_id, kind, fingerprint, outcome, answered, turn_id)
            SELECT ${id}, ${sessionId}, ${projectId}, ${kind.name}, ${fingerprintOf(request)},
              ${outcome}, ${answered}, ${named.turnId ?? null}
            WHERE ${sessionId} IS NULL OR EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId})`;
      };

      const heldForIt = <A, E>(request: ClientRequest<A, E>) =>
        Effect.suspend(() => {
          const holding = held.get(request.id);
          return holding === undefined || holding.fingerprint === fingerprintOf(request)
            ? Effect.succeed(holding)
            : refuseUsed(request.id);
        });

      const holdId = <A, E>(request: ClientRequest<A, E>) =>
        Effect.map(heldForIt(request), (before) => {
          const holding = before ?? { fingerprint: fingerprintOf(request), holders: 0 };
          holding.holders += 1;
          held.set(request.id, holding);
          return () => {
            holding.holders -= 1;
            if (holding.holders === 0) {
              held.delete(request.id);
            }
          };
        });

      const answered = <A, E>(
        request: ClientRequest<A, E>,
      ): Effect.Effect<Option.Option<A>, E | RequestIdUsed> =>
        Effect.gen(function* () {
          const found = yield* Effect.orDie(receiptOf(request.id));
          if (Option.isNone(found)) {
            return Option.none<A>();
          }
          const receipt = found.value;
          if (receipt.fingerprint !== fingerprintOf(request)) {
            return yield* refuseUsed(request.id);
          }
          if (receipt.outcome === "refused") {
            const refusal = yield* Effect.orDie(
              Schema.decodeEffect(request.kind.refusal)(receipt.answered),
            );
            return yield* Effect.fail(refusal);
          }
          return Option.some(
            yield* Effect.orDie(Schema.decodeEffect(request.kind.answer)(receipt.answered)),
          );
        });

      const keepRefusal = <A, E>(request: ClientRequest<A, E>, refusal: E) =>
        request.liftable?.(refusal) === true
          ? Effect.void
          : Schema.encodeEffect(request.kind.refusal)(refusal).pipe(
              Effect.flatMap((refused) => write(request, "refused", refused)),
              Effect.orDie,
            );

      const once = <A, E, B>(
        request: ClientRequest<A, E>,
        carryOut: (keep: KeepReceipt<A>) => Effect.Effect<B, E>,
      ) => {
        const keep: KeepReceipt<A> = (answer, named) =>
          Schema.encodeEffect(request.kind.answer)(answer).pipe(
            Effect.flatMap((accepted) => write(request, "accepted", accepted, named)),
            Effect.asVoid,
            Effect.orDie,
          );
        return inTurn.withPermit(
          Effect.flatMap(
            answered(request),
            Option.match({
              onNone: (): Effect.Effect<A | B, E | RequestIdUsed> =>
                Effect.andThen(
                  heldForIt(request),
                  Effect.tapError(carryOut(keep), (refusal) => keepRefusal(request, refusal)),
                ),
              onSome: (answer) => Effect.succeed(answer),
            }),
          ),
        );
      };

      return Receipts.of({ answered, once, holdId });
    }),
  );
}
