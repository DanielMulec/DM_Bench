import { Effect } from "effect";

import { SessionNotFound } from "../shapes.ts";
import { renameRequest, seenRequest } from "./client-requests.ts";
import type { Rename, Seen } from "./client-requests.ts";
import { oweName } from "./naming.ts";
import { refuseRename } from "./refusals.ts";
import type { SendingState } from "./state.ts";

export const renameSession = (state: SendingState, asked: Rename) =>
  state.receipts.once(renameRequest(asked), (keep) =>
    Effect.uninterruptible(
      Effect.suspend(() =>
        state.deletions.has(asked.sessionId)
          ? refuseRename("sessionNotFound", "The Host has no such Session.")
          : Effect.andThen(
              state.taking.withPermit(
                state.projects.rename(
                  asked.sessionId,
                  asked.title,
                  Effect.andThen(keep(), oweName(state, asked.sessionId)),
                ),
              ),
              state.owedWork.wake(asked.sessionId),
            ),
      ),
    ),
  );

export const tellSeen = (state: SendingState, asked: Seen) =>
  state.receipts.once(seenRequest(asked), (keep) =>
    Effect.suspend(() =>
      state.deletions.has(asked.sessionId)
        ? new SessionNotFound({ sessionId: asked.sessionId })
        : state.projects.seen(asked.sessionId, asked.endedTurn, keep()),
    ),
  );
