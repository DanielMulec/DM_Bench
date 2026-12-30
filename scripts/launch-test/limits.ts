import { setTimeout as sleep } from "node:timers/promises";

export const pollMillis = 100;

export const withinLimit = <A>(work: Promise<A>, millis: number): Promise<A | undefined> =>
  Promise.race([work, sleep(millis, undefined, { ref: false })]);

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

/**
 * Asks until it finds something, and fails once the limit has passed, also when an answer never
 * comes, or once `endedBy` says why there is nothing more to find.
 */
export const pollUntilFound = async <A>(
  found: () => A | undefined | Promise<A | undefined>,
  limitMillis: number,
  endedBy: () => string | undefined,
): Promise<A> => {
  const deadline = performance.now() + limitMillis;
  for (;;) {
    const result = await withinLimit(
      Promise.resolve(found()),
      Math.max(deadline - performance.now(), 0),
    );
    if (result !== undefined) {
      return result;
    }
    const end = endedBy();
    if (end !== undefined) {
      throw new Error(end);
    }
    if (performance.now() > deadline) {
      throw new Error(`not within ${limitMillis / 1000} seconds`);
    }
    await sleep(pollMillis);
  }
};
