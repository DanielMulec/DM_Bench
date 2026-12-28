/**
 * Images behind the Host's port: a real Host on a throwaway Data Folder, asked over HTTP as the
 * Window's page asks and as a Client asks over the connection, with a stand-in Harness Adapter
 * that notes the message each Turn starts with and every title call. Time passes on the test
 * clock only, apart from the connection's own pings and time limits.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Clock, Effect, Exit, Fiber, FileSystem, Option, Redacted, Stream } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { hostImagesOf } from "./client/images.ts";
import type { HarnessAdapter, HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { coreMigrations, databaseFileName, startHost } from "./host.ts";
import type { HostModule, RunningHost } from "./host.ts";
import { AnswerText, accessHeader, SessionItemId } from "./shapes.ts";
import type { ImageId, SessionId, StoredImage, WholeSession } from "./shapes.ts";
import { filesFolderName } from "./stored-images.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const mebibyte = 1024 * 1024;

// The first bytes of each format DM Bench takes, then bytes of no meaning, as a test's image.
const png = (size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const gif = () => new TextEncoder().encode("GIF89a and the rest");
const webp = () => new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 and the rest");
const text = () => new TextEncoder().encode("Plain text, named as if it were an image.");

const answeredAndEnded: ReadonlyArray<HarnessReport> = [
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: "Seen." }),
    closing: "completed",
  },
  { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage: null },
];

/**
 * A stand-in Harness Adapter that answers each Turn and notes its message, each message sent into
 * a Turn and each title call. Where it takes a message while a Turn runs, a Turn of images alone
 * works until it takes one.
 */
const notingHarness = (capabilities: HarnessAdapter["capabilities"] = ["images"]) => {
  const started: Array<TurnStart["message"]> = [];
  const sentInto: Array<TurnStart["message"]> = [];
  const titleCalls: Array<string> = [];
  const waitsForWords = capabilities.includes("messageWhileTurnRuns");
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend((): Stream.Stream<HarnessReport> => {
      started.push(start.message);
      const taken: HarnessReport = { _tag: "MessageTaken", id: start.message.id, rawId: null };
      if (!waitsForWords || start.message.text !== "") {
        return Stream.fromIterable([taken, ...answeredAndEnded]);
      }
      return Stream.concat(
        Stream.make(taken),
        inputs.pipe(
          Stream.filter((input) => input._tag === "SendMessage"),
          Stream.take(1),
          Stream.tap((input) => Effect.sync(() => sentInto.push(input.message))),
          Stream.flatMap((input) =>
            Stream.fromIterable<HarnessReport>([
              { _tag: "MessageTaken", id: input.message.id, rawId: null },
              ...answeredAndEnded,
            ]),
          ),
        ),
      );
    });
  const module: HostModule = {
    id: "noting",
    harnessAdapter: {
      name: "A Harness that notes what it is handed",
      capabilities,
      installCommand: "install it",
      signInCommand: "sign it in",
      conversationRetentionSetting: "keepFor",
      permissionModes: ["fullAccess"],
      plan: false,
      askDeclarations: () => Effect.succeed(null),
      runTurn,
      makeTitle: ({ message }) =>
        Effect.sync(() => {
          titleCalls.push(message);
          return "A made title";
        }),
    },
  };
  return { started, sentInto, titleCalls, module };
};

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-images-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, modules: ReadonlyArray<HostModule> = []) =>
  startHost({ dataFolder, port: 0, access, modules });

const imagesOf = (host: RunningHost, withAccess = access) =>
  hostImagesOf({ url: host.url, access: withAccess });

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

/** What a bare HTTP request to the Host's port was answered with. */
interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly body: Buffer;
}

/** A bare HTTP request to the Host's port, its path sent as written, as no browser would. */
const bare = (
  host: RunningHost,
  method: string,
  path: string,
  headers: Readonly<Record<string, string>> = {},
  body?: Uint8Array,
) =>
  Effect.callback<Answer>((resume) => {
    const sent = request(
      { host: "127.0.0.1", port: host.port, method, path, headers },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end(body);
  });

const filesIn = (dataFolder: string) => {
  try {
    return readdirSync(join(dataFolder, filesFolderName));
  } catch {
    return [];
  }
};

const listedIn = (dataFolder: string) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    return db.prepare("SELECT id, type, size FROM stored_files ORDER BY rowid").all();
  } finally {
    db.close();
  }
};

/** A Session Item's content as the Host saved it in its database, as JSON. */
const savedContentOf = (dataFolder: string, id: string): string => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    const row = db.prepare("SELECT content FROM session_items WHERE id = ?").get(id);
    return String(row?.["content"]);
  } finally {
    db.close();
  }
};

const startSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  return (yield* client.StartSession({ projectId: project.id })).id;
});

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

/** Asks the Host for the Session until its Turns have all ended. */
const untilEnded = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length > 0 && whole.turns.every((turn) => turn.end !== null)) {
      return whole;
    }
    yield* TestClock.adjust("10 millis");
  }
  return assert.fail("The Session's Turn did not end.");
});

const titleOf = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const head = yield* client.OpenList().pipe(Stream.runHead);
  const list = Option.getOrThrow(head);
  return list._tag === "WholeList"
    ? list.projects.flatMap(({ sessions }) => sessions).find(({ id }) => id === sessionId)?.title
    : assert.fail(list._tag);
});

const send = (
  client: HostClient,
  sessionId: SessionId,
  messageText: string,
  images: ReadonlyArray<string>,
) =>
  client.SendMessage({
    sessionId,
    itemId: SessionItemId.make(randomUUID()),
    text: messageText,
    images,
  });

const ids = (images: ReadonlyArray<StoredImage>): ReadonlyArray<ImageId> =>
  images.map(({ id }) => id);

/** Why the Host refused a message, by its reason, or the tag of another failure. */
const refusalOf = <A, E extends { readonly _tag: string }>(exit: Exit.Exit<A, E>) => {
  const error = Exit.isFailure(exit)
    ? exit.cause.reasons.flatMap((reason) => (reason._tag === "Fail" ? [reason.error] : []))[0]
    : undefined;
  return error !== undefined && "reason" in error ? error.reason : error?._tag;
};

describe("storing an image over HTTP", () => {
  it.effect(
    "stores a PNG, a JPEG, a GIF and a WebP, each told by its first bytes, and answers its id, type and size",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder);

        const stored: Array<StoredImage> = [];
        for (const bytes of [png(), jpeg(), gif(), webp()]) {
          stored.push(yield* imagesOf(host).store(bytes));
        }

        assert.deepStrictEqual(
          stored.map(({ size, type }) => [type, size]),
          [
            ["image/png", 64],
            ["image/jpeg", 8],
            ["image/gif", gif().byteLength],
            ["image/webp", webp().byteLength],
          ],
        );
        assert.strictEqual(new Set(stored.map(({ id }) => id)).size, 4);
        assert.sameMembers(
          filesIn(dataFolder),
          stored.map(({ id }) => id),
        );
        assert.deepStrictEqual(
          listedIn(dataFolder),
          stored.map(({ id, size, type }) => ({ id, type, size })),
        );
        assert.deepStrictEqual(
          new Uint8Array(readFileSync(join(dataFolder, filesFolderName, stored[0]?.id ?? ""))),
          png(),
        );
      }),
  );

  it.effect(
    "refuses a file of another type, whatever it is named as, and one past 10 MiB, and keeps neither",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder);

        const wrongType = yield* Effect.flip(imagesOf(host).store(text()));
        const named = yield* bare(
          host,
          "POST",
          "/images",
          { [accessHeader]: Redacted.value(access), "content-type": "image/png" },
          text(),
        );
        const tooLarge = yield* Effect.flip(imagesOf(host).store(png(10 * mebibyte + 1)));

        assert.deepStrictEqual(wrongType, {
          _tag: "Refused",
          reason: "typeNotTaken",
          detail: "An image is a PNG, a JPEG, a GIF or a WebP file, told by its first bytes.",
        });
        assert.strictEqual(named.status, 415);
        assert.deepInclude(tooLarge, { _tag: "Refused", reason: "tooLarge" });
        assert.deepStrictEqual(filesIn(dataFolder), []);
        assert.deepStrictEqual(listedIn(dataFolder), []);
      }),
  );

  it.effect("stores an image of exactly 10 MiB", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);

      const stored = yield* imagesOf(host).store(png(10 * mebibyte));

      assert.strictEqual(stored.size, 10 * mebibyte);
    }),
  );
});

describe("the access of the images' HTTP requests", () => {
  it.effect("refuses storing without valid access before it writes anything", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const host = yield* hostOn(dataFolder);

      const wrong = yield* Effect.flip(
        imagesOf(host, Redacted.make("another-access")).store(png()),
      );
      const none = yield* bare(host, "POST", "/images", {}, png());
      const inTheAddress = yield* bare(
        host,
        "POST",
        `/images?${accessHeader}=${Redacted.value(access)}`,
        {},
        png(),
      );

      assert.deepInclude(wrong, { _tag: "Refused", reason: "accessRefused" });
      assert.strictEqual(none.status, 401);
      assert.strictEqual(inTheAddress.status, 401);
      assert.deepStrictEqual(filesIn(dataFolder), []);
      assert.deepStrictEqual(listedIn(dataFolder), []);
    }),
  );

  it.effect("refuses reading without valid access, and with it serves the image", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);
      const stored = yield* imagesOf(host).store(png());

      const wrong = yield* Effect.flip(
        imagesOf(host, Redacted.make("another-access")).read(stored.id),
      );
      const none = yield* bare(host, "GET", `/images/${stored.id}`);
      const read = yield* imagesOf(host).read(stored.id);

      assert.deepInclude(wrong, { _tag: "Refused", reason: "accessRefused" });
      assert.strictEqual(none.status, 401);
      assert.notInclude(none.body.toString("utf8"), "PNG");
      assert.deepStrictEqual(
        new Uint8Array(yield* Effect.promise(() => read.arrayBuffer())),
        png(),
      );
    }),
  );

  it.effect(
    "answers a browser's cross-origin check for any origin, letting the access header through, and still refuses the request without access",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder);
        const origin = { origin: "dm-bench://window" };

        const check = yield* bare(host, "OPTIONS", "/images", {
          ...origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": `${accessHeader},content-type`,
        });
        const store = yield* bare(host, "POST", "/images", origin, png());
        const stored = yield* imagesOf(host).store(png());
        const readCheck = yield* bare(host, "OPTIONS", `/images/${stored.id}`, {
          origin: "http://another.example",
          "access-control-request-method": "GET",
          "access-control-request-headers": accessHeader,
        });
        const read = yield* bare(host, "GET", `/images/${stored.id}`, origin);

        assert.strictEqual(check.status, 204);
        assert.strictEqual(check.headers["access-control-allow-origin"], "*");
        assert.include(String(check.headers["access-control-allow-headers"]), accessHeader);
        assert.include(String(check.headers["access-control-allow-methods"]), "POST");
        assert.strictEqual(readCheck.status, 204);
        assert.include(String(readCheck.headers["access-control-allow-methods"]), "GET");
        assert.strictEqual(store.status, 401);
        assert.strictEqual(store.headers["access-control-allow-origin"], "*");
        assert.strictEqual(read.status, 401);
        assert.strictEqual(filesIn(dataFolder).length, 1);
      }),
  );
});

describe("reading an image over HTTP", () => {
  it.effect(
    "serves a PNG, a JPEG, a GIF and a WebP each under the type of its bytes, with the header that keeps a browser from guessing",
    () =>
      Effect.gen(function* () {
        const host = yield* hostOn(yield* throwawayDataFolder);
        const each = [
          ["image/png", png()],
          ["image/jpeg", jpeg()],
          ["image/gif", gif()],
          ["image/webp", webp()],
        ] as const;

        for (const [type, bytes] of each) {
          const stored = yield* imagesOf(host).store(bytes);
          const read = yield* bare(host, "GET", `/images/${stored.id}`, {
            [accessHeader]: Redacted.value(access),
          });
          const readBack = yield* imagesOf(host).read(stored.id);

          assert.strictEqual(stored.type, type);
          assert.strictEqual(read.status, 200);
          assert.strictEqual(read.headers["content-type"], type);
          assert.strictEqual(read.headers["x-content-type-options"], "nosniff");
          assert.strictEqual(read.headers["access-control-allow-origin"], "*");
          assert.deepStrictEqual(new Uint8Array(read.body), bytes);
          assert.strictEqual(readBack.type, type);
        }
      }),
  );

  it.effect("refuses an id that is a path, and an id it did not make", () =>
    Effect.gen(function* () {
      const host = yield* hostOn(yield* throwawayDataFolder);
      const stored = yield* imagesOf(host).store(png());
      const withAccess = { [accessHeader]: Redacted.value(access) };

      const answers = yield* Effect.forEach(
        [
          `/images/../${databaseFileName}`,
          `/images/..%2F${databaseFileName}`,
          `/images/${stored.id}/../../${databaseFileName}`,
          `/images/%2E%2E%2F${filesFolderName}%2F${stored.id}`,
          `/images/${stored.id}.png`,
          `/images/another/../${stored.id}`,
          `http://127.0.0.1:${host.port}/images/another/../${stored.id}`,
          `/images/./${stored.id}`,
          `/images/${randomUUID()}`,
          "/images/",
        ],
        (path) => bare(host, "GET", path, withAccess),
      );

      assert.deepStrictEqual(
        answers.map(({ status }) => status),
        [404, 404, 404, 404, 404, 404, 404, 404, 404, 404],
      );
      assert.isFalse(answers.some(({ body }) => body.includes("SQLite")));
    }),
  );

  it.effect("reads an image back by its id after a restart", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      const stored = yield* Effect.scoped(
        Effect.flatMap(hostOn(dataFolder), (host) => imagesOf(host).store(webp())),
      );

      const read = yield* Effect.scoped(
        Effect.flatMap(hostOn(dataFolder), (host) => imagesOf(host).read(stored.id)),
      );

      assert.strictEqual(read.type, "image/webp");
      assert.deepStrictEqual(
        new Uint8Array(yield* Effect.promise(() => read.arrayBuffer())),
        webp(),
      );
    }),
  );

  it.effect("stores images on a Data Folder saved before images were kept", () =>
    Effect.gen(function* () {
      const dataFolder = yield* throwawayDataFolder;
      yield* Effect.scoped(
        startHost({
          dataFolder,
          port: 0,
          access,
          modules: [],
          migrations: coreMigrations.filter(({ id }) => id < 17),
        }),
      );

      const host = yield* hostOn(dataFolder);
      const stored = yield* imagesOf(host).store(png());

      assert.deepStrictEqual(listedIn(dataFolder), [
        { id: stored.id, type: "image/png", size: 64 },
      ]);
    }),
  );
});

describe("a message with images", () => {
  it.effect(
    "is saved with each image's id, type and size, and starts its Turn with each image's type and bytes in their order",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const first = yield* imagesOf(host).store(jpeg());
        const second = yield* imagesOf(host).store(png());

        yield* send(client, sessionId, "What is in these?", [first.id, second.id]);
        const whole = yield* untilEnded(client, sessionId);

        const message = whole.items.find((item) => item.content._tag === "UserMessage");
        assert.deepStrictEqual(
          message?.content._tag === "UserMessage" ? message.content.images : undefined,
          [first, second],
        );
        assert.deepStrictEqual(JSON.parse(savedContentOf(dataFolder, message?.id ?? "")), {
          _tag: "UserMessage",
          text: "What is in these?",
          sentBy: "window",
          images: [first, second].map(({ id, size, type }) => ({ id, type, size })),
        });
        assert.deepStrictEqual(
          harness.started.map(({ images, text: said }) => [
            said,
            images.map(({ bytes, type }) => [type, [...bytes]]),
          ]),
          [
            [
              "What is in these?",
              [
                ["image/jpeg", [...jpeg()]],
                ["image/png", [...png()]],
              ],
            ],
          ],
        );
      }),
  );

  it.effect(
    "of images alone is sent, gives the Session no title and starts no title call; the next message with words gives the title",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const host = yield* hostOn(yield* throwawayDataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const stored = yield* imagesOf(host).store(png());

        yield* send(client, sessionId, "", [stored.id]);
        yield* untilEnded(client, sessionId);
        const titleAfterImages = yield* titleOf(client, sessionId);
        yield* TestClock.adjust("1 minute");
        const callsAfterImages = [...harness.titleCalls];
        yield* send(client, sessionId, "Now with words.", []);
        yield* untilEnded(client, sessionId);
        yield* TestClock.adjust("1 minute");

        assert.deepStrictEqual(
          harness.started.map(({ images, text: said }) => [said, images.length]),
          [
            ["", 1],
            ["Now with words.", 0],
          ],
        );
        assert.isNull(titleAfterImages);
        assert.deepStrictEqual(callsAfterImages, []);
        assert.deepStrictEqual(harness.titleCalls, ["Now with words."]);
      }),
  );

  it.effect(
    "is refused, with its reason, for an id that names no image, more than 20 images, and more than 80 MiB together",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const host = yield* hostOn(yield* throwawayDataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const small = yield* Effect.forEach(Array.from({ length: 21 }), () =>
          imagesOf(host).store(png()),
        );
        const large = yield* Effect.forEach(Array.from({ length: 8 }), () =>
          imagesOf(host).store(png(10 * mebibyte)),
        );

        const unknown = yield* Effect.exit(send(client, sessionId, "Look.", [randomUUID()]));
        const aPath = yield* Effect.exit(
          send(client, sessionId, "Look.", [`../${databaseFileName}`]),
        );
        const tooMany = yield* Effect.exit(send(client, sessionId, "Look.", ids(small)));
        const tooLarge = yield* Effect.exit(
          send(client, sessionId, "Look.", [...ids(large), small[0]?.id ?? ""]),
        );
        const twenty = yield* Effect.exit(send(client, sessionId, "Look.", ids(small.slice(1))));
        yield* untilEnded(client, sessionId);
        const eighty = yield* Effect.exit(send(client, sessionId, "Look.", ids(large)));
        yield* untilEnded(client, sessionId);

        assert.deepStrictEqual(
          [unknown, aPath, tooMany, tooLarge].map((exit) => refusalOf(exit)),
          ["imageNotFound", "imageNotFound", "tooManyImages", "imagesTooLarge"],
        );
        assert.isTrue(Exit.isSuccess(twenty));
        assert.isTrue(Exit.isSuccess(eighty));
        assert.deepStrictEqual(
          harness.started.map(({ images }) => images.length),
          [20, 8],
        );
      }),
  );

  it.effect(
    "is refused, and nothing saved, when the file of an image it names can no longer be read",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const stored = yield* imagesOf(host).store(png());
        rmSync(join(dataFolder, filesFolderName, stored.id));

        const refused = yield* Effect.exit(send(client, sessionId, "Look.", [stored.id]));

        assert.strictEqual(refusalOf(refused), "imageNotFound");
        assert.deepStrictEqual((yield* wholeOf(client, sessionId)).items, []);
        assert.deepStrictEqual(harness.started, []);
      }),
  );

  it.effect(
    "of images alone, whose Turn takes the first words sent into it, has those words make the title",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness(["images", "messageWhileTurnRuns"]);
        const host = yield* hostOn(yield* throwawayDataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const stored = yield* imagesOf(host).store(png());

        yield* send(client, sessionId, "", [stored.id]);
        const titleWhileImagesAlone = yield* titleOf(client, sessionId);
        const intoTurn = yield* Effect.exit(send(client, sessionId, "And these words.", []));
        yield* untilEnded(client, sessionId);
        yield* TestClock.adjust("1 minute");

        assert.isNull(titleWhileImagesAlone);
        assert.isTrue(Exit.isSuccess(intoTurn));
        assert.deepStrictEqual(harness.titleCalls, ["And these words."]);
        assert.strictEqual(yield* titleOf(client, sessionId), "A made title");
      }),
  );

  it.effect("is refused where the Harness Adapter declares no Capability for images", () =>
    Effect.gen(function* () {
      const harness = notingHarness([]);
      const host = yield* hostOn(yield* throwawayDataFolder, [harness.module]);
      const client = yield* connect(host);
      const sessionId = yield* startSession(client);
      const stored = yield* imagesOf(host).store(png());

      const refused = yield* Effect.exit(send(client, sessionId, "Look.", [stored.id]));

      assert.strictEqual(refusalOf(refused), "imagesNotTaken");
      assert.deepStrictEqual(harness.started, []);
    }),
  );
});

describe("a message with images sent into a running Turn", () => {
  it.effect(
    "is saved in the running Turn with each image's id, type and size, and handed to the Harness Adapter with each image's type and bytes",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness(["images", "messageWhileTurnRuns"]);
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const first = yield* imagesOf(host).store(png());
        const intoTurn = [yield* imagesOf(host).store(jpeg()), yield* imagesOf(host).store(webp())];

        yield* send(client, sessionId, "", [first.id]);
        const sent = yield* Effect.exit(
          send(client, sessionId, "This is what it printed.", ids(intoTurn)),
        );
        const whole = yield* untilEnded(client, sessionId);

        assert.isTrue(Exit.isSuccess(sent));
        const messages = whole.items.flatMap((item) =>
          item.content._tag === "UserMessage"
            ? [{ turnId: item.turnId, text: item.content.text, images: item.content.images }]
            : [],
        );
        assert.deepStrictEqual(messages, [
          { turnId: whole.turns[0]?.id ?? null, text: "", images: [first] },
          {
            turnId: whole.turns[0]?.id ?? null,
            text: "This is what it printed.",
            images: intoTurn,
          },
        ]);
        assert.strictEqual(whole.turns.length, 1);
        assert.deepStrictEqual(
          harness.sentInto.map(({ images, text: said }) => [
            said,
            images.map(({ bytes, type }) => [type, [...bytes]]),
          ]),
          [
            [
              "This is what it printed.",
              [
                ["image/jpeg", [...jpeg()]],
                ["image/webp", [...webp()]],
              ],
            ],
          ],
        );
      }),
  );
});

describe("the images of a message, checked again on their bytes as it is sent", () => {
  it.effect(
    "refuse the message, with its reason, when a file's bytes no longer tell a type DM Bench takes, and when a file has grown past 10 MiB",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        const changedType = yield* imagesOf(host).store(png());
        const grown = yield* imagesOf(host).store(png());
        writeFileSync(join(dataFolder, filesFolderName, changedType.id), text());
        writeFileSync(join(dataFolder, filesFolderName, grown.id), png(10 * mebibyte + 1));

        const wrongType = yield* Effect.exit(send(client, sessionId, "Look.", [changedType.id]));
        const tooLarge = yield* Effect.exit(send(client, sessionId, "Look.", [grown.id]));

        assert.deepStrictEqual(
          [wrongType, tooLarge].map((exit) => refusalOf(exit)),
          ["imageTypeNotTaken", "imageTooLarge"],
        );
        assert.deepStrictEqual((yield* wholeOf(client, sessionId)).items, []);
        assert.deepStrictEqual(harness.started, []);
      }),
  );
});

const listedIds = (dataFolder: string) => listedIn(dataFolder).map((row) => String(row["id"]));

/**
 * Asks the Host for the image until it answers that it has none and no longer lists it: its
 * listing goes after its file.
 */
const untilRemoved = Effect.fnUntraced(function* (
  host: RunningHost,
  dataFolder: string,
  id: ImageId,
) {
  for (let asked = 0; asked < 500; asked += 1) {
    const read = yield* Effect.flip(imagesOf(host).read(id)).pipe(Effect.option);
    const notFound =
      Option.isSome(read) && read.value._tag === "Refused" && read.value.reason === "notFound";
    if (notFound && !listedIds(dataFolder).includes(id)) {
      return;
    }
  }
  assert.fail("The Host did not remove the image.");
});

describe("removing stored files", () => {
  it.effect(
    "removes the files a deleted Session's messages name, their files and listings, and leaves those another Session's messages name and those no message names yet",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const deleted = yield* startSession(client);
        const other = yield* startSession(client);
        const onlyDeleted = yield* imagesOf(host).store(png());
        const shared = yield* imagesOf(host).store(jpeg());
        const onlyOther = yield* imagesOf(host).store(gif());
        const unsent = yield* imagesOf(host).store(webp());
        yield* send(client, deleted, "These.", [onlyDeleted.id, shared.id]);
        yield* untilEnded(client, deleted);
        yield* send(client, other, "And these.", [shared.id, onlyOther.id]);
        yield* untilEnded(client, other);

        yield* client.DeleteSession({ sessionId: deleted });

        const kept = [shared.id, onlyOther.id, unsent.id];
        assert.sameMembers(filesIn(dataFolder), kept);
        assert.sameMembers(listedIds(dataFolder), kept);
        const read = yield* imagesOf(host).read(shared.id);
        assert.strictEqual(read.type, "image/jpeg");
        const gone = yield* Effect.flip(imagesOf(host).read(onlyDeleted.id));
        assert.deepInclude(gone, { _tag: "Refused", reason: "notFound" });
      }),
  );

  it.effect(
    "removes at the Host's start each file no saved message names once it is older than 24 hours, and keeps a file a message names",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const { named, unsent } = yield* Effect.scoped(
          Effect.gen(function* () {
            const host = yield* hostOn(dataFolder, [harness.module]);
            const client = yield* connect(host);
            const sessionId = yield* startSession(client);
            const sent = yield* imagesOf(host).store(png());
            yield* send(client, sessionId, "This.", [sent.id]);
            yield* untilEnded(client, sessionId);
            return { named: sent, unsent: yield* imagesOf(host).store(jpeg()) };
          }),
        );
        const restartAfter = (passed: Duration.Input) =>
          Effect.andThen(TestClock.adjust(passed), Effect.scoped(hostOn(dataFolder)));

        yield* restartAfter("23 hours");
        const afterADayLess = filesIn(dataFolder);
        yield* restartAfter("1 hour");
        const atADay = filesIn(dataFolder);
        yield* restartAfter("1 minute");

        assert.sameMembers(afterADayLess, [named.id, unsent.id]);
        assert.sameMembers(atADay, [named.id, unsent.id]);
        assert.deepStrictEqual(filesIn(dataFolder), [named.id]);
        assert.deepStrictEqual(listedIds(dataFolder), [named.id]);
      }),
  );

  it.effect(
    "removes once a day while the Host runs each file no saved message names once it is older than 24 hours, keeps a younger one and one a message names, and refuses a message that names a removed one",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessionId = yield* startSession(client);
        yield* TestClock.adjust("12 hours");
        const named = yield* imagesOf(host).store(png());
        const unsent = yield* imagesOf(host).store(gif());
        yield* send(client, sessionId, "This.", [named.id]);
        yield* untilEnded(client, sessionId);
        yield* TestClock.adjust("14 hours");
        const younger = yield* imagesOf(host).store(jpeg());

        yield* TestClock.adjust("22 hours");
        yield* untilRemoved(host, dataFolder, unsent.id);
        const sentAfterTheRemoval = yield* Effect.exit(
          send(client, sessionId, "Late.", [unsent.id]),
        );

        assert.strictEqual(refusalOf(sentAfterTheRemoval), "imageNotFound");
        assert.sameMembers(filesIn(dataFolder), [named.id, younger.id]);
        assert.sameMembers(listedIds(dataFolder), [named.id, younger.id]);
        const read = yield* imagesOf(host).read(named.id);
        assert.strictEqual(read.type, "image/png");
      }),
  );

  it.effect(
    "keeps each image a message names that is sent as the daily removal runs, and removes each the removal took before the message, which is then refused",
    () =>
      Effect.gen(function* () {
        const harness = notingHarness();
        const dataFolder = yield* throwawayDataFolder;
        const host = yield* hostOn(dataFolder, [harness.module]);
        const client = yield* connect(host);
        const sessions = yield* Effect.forEach(Array.from({ length: 6 }), () =>
          startSession(client),
        );
        const stored = yield* Effect.forEach(sessions, () => imagesOf(host).store(png()));
        const witness = yield* imagesOf(host).store(gif());
        yield* TestClock.adjust("1 day");
        yield* TestClock.adjust("1439 minutes");

        const sending = yield* Effect.forEach(sessions, (sessionId, place) =>
          Effect.forkChild(
            Effect.exit(send(client, sessionId, "This.", [stored[place]?.id ?? ""])),
          ),
        );
        yield* TestClock.adjust("1 minute");
        const exits = yield* Effect.forEach(sending, Fiber.join);
        yield* untilRemoved(host, dataFolder, witness.id);
        const sent = stored.filter((_, place) => Exit.isSuccess(exits[place] ?? Exit.fail(null)));
        const refused = stored.filter((image) => !sent.includes(image));
        yield* Effect.forEach(refused, ({ id }) => untilRemoved(host, dataFolder, id));
        const named = yield* Effect.forEach(sessions, (sessionId) =>
          Effect.map(wholeOf(client, sessionId), ({ items }) =>
            items.flatMap((item) =>
              item.content._tag === "UserMessage" ? item.content.images.map(({ id }) => id) : [],
            ),
          ),
        );
        const readBack = yield* Effect.forEach(sent, ({ id }) =>
          Effect.map(imagesOf(host).read(id), ({ type }) => type),
        );

        assert.deepStrictEqual(
          exits.flatMap((exit) => (Exit.isSuccess(exit) ? [] : [refusalOf(exit)])),
          refused.map(() => "imageNotFound"),
        );
        assert.sameMembers(named.flat(), [...ids(sent)]);
        assert.deepStrictEqual(
          readBack,
          sent.map(() => "image/png"),
        );
        assert.sameMembers(filesIn(dataFolder), [...ids(sent)]);
        assert.sameMembers(listedIds(dataFolder), [...ids(sent)]);
      }),
  );

  it.effect(
    "removes a file the Host made in its folder of files and never listed once it is older than 24 hours, and keeps a younger one",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const folder = join(dataFolder, filesFolderName);
        mkdirSync(folder, { recursive: true });
        const old = randomUUID();
        const young = randomUUID();
        writeFileSync(join(folder, old), png());
        utimesSync(join(folder, old), 0, 0);
        yield* TestClock.adjust("25 hours");
        const youngAt = (yield* Clock.currentTimeMillis) / 1000;
        writeFileSync(join(folder, young), png());
        utimesSync(join(folder, young), youngAt, youngAt);

        yield* Effect.scoped(hostOn(dataFolder));

        assert.deepStrictEqual(filesIn(dataFolder), [young]);
        assert.deepStrictEqual(listedIds(dataFolder), []);
      }),
  );
});
