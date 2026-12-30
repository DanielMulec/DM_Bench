import { Effect } from "effect";

import { SessionNotFound } from "../shapes.ts";
import { renameRequest, seenRequest } from "./client-requests.ts";
import type { Rename, Seen } from "./client-requests.ts";
import { writeTitle } from "./naming.ts";
import { refuseRename } from "./refusals.ts";
import type { SendingState } from "./state.ts";

/** Renames the Session as `Sending.rename` promises. */
export const renameSession = (state: SendingState, asked: Rename) =>
  state.receipts.once(renameRequest(asked), (keep) =>
    Effect.uninterruptible(
      Effect.suspend(() =>
        state.deletions.has(asked.sessionId)
          ? refuseRename("sessionNotFound", "The Host has no such Session.")
          : Effect.andThen(
              state.projects.rename(asked.sessionId, asked.title, keep()),
              state.taking.withPermit(writeTitle(state, asked.sessionId)),
            ),
      ),
    ),
  );

/** Keeps that the user sees the Session as `Sending.seen` promises. */
export const tellSeen = (state: SendingState, asked: Seen) =>
  state.receipts.once(seenRequest(asked), (keep) =>
    Effect.suspend(() =>
      state.deletions.has(asked.sessionId)
        ? new SessionNotFound({ sessionId: asked.sessionId })
        : state.projects.seen(asked.sessionId, asked.endedTurn, keep()),
    ),
  );
