const atOnceOnAComputerOfOnesOwn = 2;

/**
 * How many workers run the tests at once: two, or `DM_BENCH_MAX_WORKERS`, and in CI Vitest's own
 * number. Vitest refuses projects of different numbers, so each project of a configuration takes it.
 */
export const testWorkers = (
  environment: Readonly<Record<string, string | undefined>>,
): { readonly maxWorkers?: number } => {
  if ((environment["CI"] ?? "") !== "") {
    return {};
  }
  const asked = Number(environment["DM_BENCH_MAX_WORKERS"]);
  return { maxWorkers: Number.isInteger(asked) && asked > 0 ? asked : atOnceOnAComputerOfOnesOwn };
};
