import { Effect } from "effect";

import { Asker } from "../client/connection.ts";

/** Tells who asks the request under way that it went out, as a real connection does at the write. */
export const tellItWentOut = Effect.map(Asker, ({ wentOut }) => wentOut());
