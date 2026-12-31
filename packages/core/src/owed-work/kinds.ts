import { Effect, Schema } from "effect";
import type { Duration } from "effect";

import type { SessionId } from "../shapes.ts";

/** A kind of work the Host owes, with the rule for a crash (ADR 0024). */
export interface OwedWorkKind {
  /** Kept with each piece over a restart, so no two kinds share one. */
  readonly name: string;
  /**
   * What the Host's next start does with a piece not done: work lost with a Harness's stream is
   * cancelled, and work safe to repeat is taken up again. Only the latter is tried again where it
   * fails while the Host runs.
   */
  readonly atHostStart: "cancelled" | "takenUpAgain";
  /** How often a piece safe to repeat is tried in all, those before a restart among them; else five times. */
  readonly triesInAll?: (saved: string) => Effect.Effect<number>;
  /** The longest a piece waits for its next try, whatever the clock was set to meanwhile; else 30 s. */
  readonly longestWait?: Duration.Duration;
  /** Whether its pieces run beside the rest of their Session's, one after another among themselves. */
  readonly besideTheRest?: boolean;
  /** The kinds whose pieces the Session's do not wait behind now, by name. */
  readonly passes?: (sessionId: SessionId) => ReadonlyArray<string>;
  /**
   * The kinds, by name, whose older pieces it goes behind all the same: they pass what it passes, so
   * that none of them holds it up behind that.
   */
  readonly takesAlong?: ReadonlyArray<string>;
  /**
   * Whether the Session's pieces of the kind can be carried out now. One that cannot keeps its place
   * and holds nothing up, and is looked at again as the Session's list is.
   */
  readonly isDue?: (sessionId: SessionId) => boolean;
  /** Run where the Host's start cancels pieces of a Session's, in that transaction. */
  readonly onceCancelled?: (sessionId: SessionId) => Effect.Effect<void>;
  /** Run before the Host takes its list up, with the pieces of the kind that can begin at once. */
  readonly beforeTakeUp?: (due: ReadonlyArray<SavedPiece>) => Effect.Effect<void>;
  /**
   * Runs `aTry` once the Host has room for one more, which only then counts among the piece's tries; to be
   * run once at most. Without it each try begins as soon as it may.
   */
  readonly onceThereIsRoom?: <A>(
    sessionId: SessionId,
    saved: string,
    aTry: Effect.Effect<A>,
  ) => Effect.Effect<A>;
  /**
   * What waits behind the piece in its Session goes ahead once it is done or given up. A piece whose
   * `carryOut` is interrupted stays on the list. A piece it answers takes its place at the list's end,
   * unless the list holds the same one: both are one step. Once `isLastTry` fails, it is given up.
   */
  readonly carryOut: (
    sessionId: SessionId,
    saved: string,
    isLastTry: boolean,
  ) => Effect.Effect<OwedPiece | void, unknown>;
  /**
   * Settles a piece none of whose tries went through, before it leaves the list. A crash in between has
   * the next start run it again. A piece it answers is carried out in its place, with tries of its own.
   * `lastTryOver` is when the last try failed or, where the Host ended in it, when the next start took it up.
   */
  readonly onGivenUp?: (
    sessionId: SessionId,
    saved: string,
    lastTryOver: number,
  ) => Effect.Effect<OwedPiece | void>;
}

export interface OwedPiece {
  readonly kind: string;
  readonly saved: string;
  /** When its first try may begin, in milliseconds on Effect's clock, also over a restart; else at once. */
  readonly availableAt?: number;
}

export interface SavedPiece {
  readonly sessionId: SessionId;
  readonly saved: string;
}

export interface OwedWorkKindOf<Piece> extends OwedWorkKind {
  readonly owes: (piece: Piece, availableAt?: number) => OwedPiece;
}

type OwedWorkRule<Piece> = Omit<
  OwedWorkKind,
  "beforeTakeUp" | "carryOut" | "name" | "onceThereIsRoom" | "onGivenUp" | "triesInAll"
> & {
  readonly triesInAll?: (piece: Piece) => number;
  readonly beforeTakeUp?: (
    due: ReadonlyArray<{ readonly sessionId: SessionId; readonly piece: Piece }>,
  ) => Effect.Effect<void>;
  readonly onceThereIsRoom?: <A>(
    sessionId: SessionId,
    piece: Piece,
    aTry: Effect.Effect<A>,
  ) => Effect.Effect<A>;
  readonly carryOut: (
    sessionId: SessionId,
    piece: Piece,
    isLastTry: boolean,
  ) => Effect.Effect<OwedPiece | void, unknown>;
  readonly onGivenUp?: (
    sessionId: SessionId,
    piece: Piece,
    lastTryOver: number,
  ) => Effect.Effect<OwedPiece | void>;
};

/** The pieces of one kind as the list keeps them, apart from how they are carried out. */
export const owedPieces = <Piece, Encoded>(name: string, piece: Schema.Codec<Piece, Encoded>) => {
  const saved = Schema.fromJsonString(Schema.toCodecJson(piece));
  const encode = Schema.encodeSync(saved);
  const decode = (text: string) => Effect.orDie(Schema.decodeEffect(saved)(text));
  const owes = (owed: Piece, availableAt?: number): OwedPiece => ({
    kind: name,
    saved: encode(owed),
    ...(availableAt === undefined ? null : { availableAt }),
  });
  return {
    name,
    owes,
    decode,
    kind: ({
      beforeTakeUp,
      carryOut,
      onceThereIsRoom,
      onGivenUp,
      triesInAll,
      ...rule
    }: OwedWorkRule<Piece>): OwedWorkKindOf<Piece> => ({
      ...rule,
      name,
      owes,
      ...(triesInAll === undefined
        ? null
        : { triesInAll: (text) => Effect.map(decode(text), triesInAll) }),
      ...(beforeTakeUp === undefined
        ? null
        : {
            beforeTakeUp: (due) =>
              Effect.flatMap(
                Effect.forEach(due, ({ saved: text, sessionId }) =>
                  Effect.map(decode(text), (owed) => ({ sessionId, piece: owed })),
                ),
                beforeTakeUp,
              ),
          }),
      ...(onceThereIsRoom === undefined
        ? null
        : {
            onceThereIsRoom: (sessionId, text, aTry) =>
              Effect.flatMap(decode(text), (owed) => onceThereIsRoom(sessionId, owed, aTry)),
          }),
      carryOut: (sessionId, text, isLastTry) =>
        Effect.flatMap(decode(text), (owed) => carryOut(sessionId, owed, isLastTry)),
      ...(onGivenUp === undefined
        ? null
        : {
            onGivenUp: (sessionId, text, lastTryOver) =>
              Effect.flatMap(decode(text), (owed) => onGivenUp(sessionId, owed, lastTryOver)),
          }),
    }),
  };
};

export const owedWorkKind = <Piece, Encoded>({
  name,
  piece,
  ...rule
}: OwedWorkRule<Piece> & {
  readonly name: string;
  readonly piece: Schema.Codec<Piece, Encoded>;
}): OwedWorkKindOf<Piece> => owedPieces(name, piece).kind(rule);
