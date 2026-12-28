import type { TrustNotRecorded } from "@dm-bench/core/host";
import { Data, Duration, Effect, Schedule, Schema, Semaphore } from "effect";
import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";

type Config = Schema.JsonObject;

const notRecorded = (message: string): TrustNotRecorded => ({ _tag: "TrustNotRecorded", message });

const hasCode = (error: unknown, code: string): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

const wordsOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isObject = (value: Schema.Json | undefined): value is Config =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The file Claude Code's file is, with every link resolved, which a write renames over. */
export const targetOf = (file: string): Effect.Effect<string, TrustNotRecorded> =>
  Effect.tryPromise({
    try: async () => {
      const target = await realpath(file);
      return (await stat(target)).isFile() ? target : null;
    },
    catch: (error) =>
      notRecorded(
        hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")
          ? `There is no ${file}.`
          : `${file} cannot be read: ${wordsOf(error)}`,
      ),
  }).pipe(
    Effect.filterOrFail(
      (target) => target !== null,
      () => notRecorded(`${file} is no file.`),
    ),
  );

const byteOrderMark = "\uFEFF";

const decodeConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject));

const configIn = (target: string): Effect.Effect<Config, TrustNotRecorded> =>
  Effect.tryPromise({
    try: () => readFile(target, "utf8"),
    catch: (error) => notRecorded(`${target} cannot be read: ${wordsOf(error)}`),
  }).pipe(
    Effect.flatMap((text) =>
      decodeConfig(text.startsWith(byteOrderMark) ? text.slice(byteOrderMark.length) : text),
    ),
    Effect.mapError((error) =>
      error._tag === "TrustNotRecorded" ? error : notRecorded(`${target} holds no JSON object.`),
    ),
    Effect.filterOrFail(
      (config) => config["projects"] === undefined || isObject(config["projects"]),
      () => notRecorded(`${target} holds no object under \`projects\`.`),
    ),
  );

const projectsOf = (config: Config): Config => {
  const projects = config["projects"];
  return isObject(projects) ? projects : {};
};

const toRecord = (config: Config, keys: ReadonlyArray<string>) => {
  const projects = projectsOf(config);
  const isEntry = (key: string) => projects[key] === undefined || isObject(projects[key]);
  return {
    write: keys.filter((key) => {
      const entry = projects[key];
      return isEntry(key) && !(isObject(entry) && entry["hasTrustDialogAccepted"] === true);
    }),
    leftAsTheyAre: keys.filter((key) => !isEntry(key)),
  };
};

const withEntry = (object: Config, key: string, value: Schema.Json): Config =>
  Object.fromEntries([...Object.entries(object), [key, value]]);

const withTrust = (config: Config, keys: ReadonlyArray<string>): Config => {
  const projects = projectsOf(config);
  const trusted = keys.reduce((all, key) => {
    const entry = projects[key];
    return withEntry(
      all,
      key,
      withEntry(isObject(entry) ? entry : {}, "hasTrustDialogAccepted", true),
    );
  }, projects);
  return withEntry(config, "projects", trusted);
};

class LockTaken extends Data.TaggedError("LockTaken") {}

// Claude Code takes a folder named after its file with `.lock` added, and waits on it while it
// is younger than about 10 seconds (#79, `references/snapshots/2026-12-28/claude-trust-probe`).
const lockOf = (file: string) => `${file}.lock`;

const lockRetries = 5;
const lockRetryEvery = Duration.millis(100);

const takeLockOnce = (file: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => mkdir(lockOf(file)),
      catch: (error) =>
        hasCode(error, "EEXIST")
          ? new LockTaken()
          : notRecorded(`${lockOf(file)} cannot be made: ${wordsOf(error)}`),
    }),
    () =>
      Effect.tryPromise(() => rmdir(lockOf(file))).pipe(
        Effect.catch((error) =>
          Effect.logWarning("DM Bench's lock on Claude Code's file was not removed.", {
            lock: lockOf(file),
            reason: wordsOf(error.cause),
          }),
        ),
      ),
  );

const lockClaudeCodesFile = (file: string) =>
  takeLockOnce(file).pipe(
    Effect.retry({
      while: (error) => error._tag === "LockTaken",
      schedule: Schedule.spaced(lockRetryEvery),
      times: lockRetries,
    }),
    Effect.catchTag("LockTaken", () =>
      Effect.fail(notRecorded(`Another program holds ${lockOf(file)}.`)),
    ),
  );

const replace = (target: string, config: Config) =>
  Effect.tryPromise({
    try: async () => {
      const temporary = `${target}.dm-bench-${randomUUID()}.tmp`;
      const mode = (await stat(target)).mode & 0o777;
      try {
        await writeFile(temporary, JSON.stringify(config, null, 2), { flag: "wx", mode });
        await chmod(temporary, mode);
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },
    catch: (error) => notRecorded(`${target} was not written: ${wordsOf(error)}`),
  });

const sameTarget = (file: string, target: string) =>
  Effect.filterOrFail(
    targetOf(file),
    (now) => now === target,
    () => notRecorded(`${file} came to lead to another file than ${target}.`),
  );

/**
 * Sets `hasTrustDialogAccepted` under `projects` for each key in Claude Code's file at `target`,
 * keeping everything else; it takes Claude Code's lock only when a key is not recorded yet, and
 * writes onto the file as read under it. `inOrder` is the one for `target`.
 */
export const recordKeys = (
  file: string,
  target: string,
  keys: ReadonlyArray<string>,
  inOrder: Semaphore.Semaphore,
): Effect.Effect<void, TrustNotRecorded> =>
  Semaphore.withPermit(
    inOrder,
    Effect.gen(function* () {
      yield* sameTarget(file, target);
      const { leftAsTheyAre, write } = toRecord(yield* configIn(target), keys);
      if (leftAsTheyAre.length > 0) {
        yield* Effect.logWarning(
          "Claude Code's file holds no object for these keys of Project Trust.",
          {
            file: target,
            keys: leftAsTheyAre,
          },
        );
      }
      if (write.length === 0) {
        return;
      }
      yield* Effect.scoped(
        Effect.andThen(
          lockClaudeCodesFile(file),
          Effect.uninterruptible(
            Effect.gen(function* () {
              yield* sameTarget(file, target);
              const config = yield* configIn(target);
              const now = toRecord(config, keys).write;
              if (now.length > 0) {
                yield* replace(target, withTrust(config, now));
              }
            }),
          ),
        ),
      );
    }),
  );
