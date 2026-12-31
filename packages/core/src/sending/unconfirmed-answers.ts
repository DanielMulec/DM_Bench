import { Effect } from "effect";

import type { ItemReported } from "../harness-contract.ts";
import { AnswerUnconfirmed, SessionItemId } from "../shapes.ts";
import type { StreamState } from "./stream-state.ts";

const unconfirmedIdOf = (request: SessionItemId): SessionItemId =>
  SessionItemId.make(`${request}-unconfirmed`);

// The answer stays and the request stays closed, as in both apps; Orca hands it over once and then
// writes a line (#102).
/**
 * Saves into the Turn that holds the Harness Request, once, that the Harness did not confirm the
 * answer, unless the Host stops, which cuts what waited for it. Run under the permit of `taking`.
 */
export const tellUnconfirmed = (
  stream: Pick<StreamState, "unconfirmed">,
  request: SessionItemId,
  hostStops: boolean,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const given = stream.unconfirmed.get(request);
    stream.unconfirmed.delete(request);
    return given === undefined || hostStops
      ? Effect.void
      : given.holder.take({
          _tag: "ItemReported",
          id: unconfirmedIdOf(request),
          rawId: null,
          subagent: given.answered.subagent,
          content: new AnswerUnconfirmed({ request }),
          closing: "completed",
        });
  });

/** As `tellUnconfirmed`, of every answer the stream still waits for as it ends. */
export const tellAllUnconfirmed = (
  stream: Pick<StreamState, "unconfirmed">,
  hostStops: boolean,
): Effect.Effect<void> =>
  Effect.forEach(
    [...stream.unconfirmed.keys()],
    (request) => tellUnconfirmed(stream, request, hostStops),
    { discard: true },
  );

/** Whether a report of a Harness Request that was answered tells that the Harness has the answer. */
export const confirmsTheAnswer = ({ closing, content }: ItemReported): boolean =>
  closing !== null && content._tag === "HarnessRequest" && content.request.answer !== null;
