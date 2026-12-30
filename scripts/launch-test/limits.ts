import { setTimeout as sleep } from "node:timers/promises";

export const withinLimit = <A>(work: Promise<A>, millis: number): Promise<A | undefined> =>
  Promise.race([work, sleep(millis, undefined, { ref: false })]);

/** What the work gives, or a failure once the limit has passed. */
export const limited = async <A>(work: Promise<A>, millis: number): Promise<A> => {
  const done = await withinLimit(
    work.then((given) => ({ given })),
    millis,
  );
  if (done === undefined) {
    throw new Error(`not within ${millis / 1000} seconds`);
  }
  return done.given;
};
