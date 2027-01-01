import { Effect, Option } from "effect";

import type { SessionId } from "../shapes.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

export const slashMenuOpened = (state: SendingState, sessionId: SessionId) =>
  state.taking.withPermit(
    Effect.gen(function* () {
      const session = yield* sessionHere(state, sessionId);
      if (state.hostStops || Option.isNone(session)) {
        return;
      }
      const { folder } = session.value;
      const aStreamReportsThem = [...state.streams.values()].some(
        ({ workingFolder }) => workingFolder === folder,
      );
      if (!aStreamReportsThem) {
        yield* state.settings.refreshSlashCommands(folder);
      }
    }),
  );
