import { Schema } from "effect";

/** A count from 0, as a revision of settings or the number of a Session Record's change. */
export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
