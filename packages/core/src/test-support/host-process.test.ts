import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostTold, killableHost, throwawayFolderAt } from "./host-process.ts";
import { throwawayDataFolder } from "./warm-streams.ts";

const told = (url: string) =>
  Schema.decodeOption(HostTold)(JSON.stringify({ _tag: "Ready", url })).pipe(
    Option.map((line) => (line._tag === "Ready" ? line.url : line._tag)),
    Option.getOrNull,
  );

describe("the Host of a test in a process of its own", { timeout: 60_000 }, () => {
  it.effect("runs on an existing throwaway folder alone", () =>
    Effect.gen(function* () {
      const folder = yield* throwawayDataFolder;
      const home = join(folder, "home");
      const installed = join(home, ".dmbench");
      const beside = join(home, ".dmbench-of-a-test");
      for (const made of [join(installed, "inside"), join(beside, "inside")]) {
        mkdirSync(made, { recursive: true });
      }
      const [toInstalled, toOutside] = [join(folder, "installed"), join(folder, "outside")];
      symlinkSync(installed, toInstalled);
      symlinkSync(import.meta.dirname, toOutside);
      const file = join(folder, "a-file");
      writeFileSync(file, "");
      const at = (path: string, of = home) => Option.getOrNull(throwawayFolderAt(path, of));
      const otherHome = join(folder, "other-home");
      mkdirSync(otherHome);
      symlinkSync(beside, join(otherHome, ".dmbench"));

      assert.strictEqual(at(folder), realpathSync(folder));
      assert.strictEqual(at(beside), realpathSync(beside));
      for (const refused of [
        "",
        "a-folder",
        import.meta.dirname,
        toOutside,
        tmpdir(),
        join(folder, "missing"),
        file,
        installed,
        join(installed, "inside"),
        join(beside, "..", ".dmbench"),
        toInstalled,
        join(toInstalled, "inside"),
      ]) {
        assert.isNull(at(refused), refused);
      }
      for (const refused of [join(otherHome, ".dmbench"), beside, join(beside, "inside")]) {
        assert.isNull(at(refused, otherHome), refused);
      }
      assert.strictEqual(at(folder, otherHome), realpathSync(folder));
    }),
  );

  it.effect(
    "runs on a throwaway folder where the Installed Copy's Data Folder links to nothing, and on none where it links to itself",
    () =>
      Effect.gen(function* () {
        const folder = yield* throwawayDataFolder;
        const homeWithLink = (name: string, target: string) => {
          const home = join(folder, name);
          mkdirSync(home);
          symlinkSync(target, join(home, ".dmbench"));
          return home;
        };
        const dangling = homeWithLink("dangling", join(folder, "missing"));
        const looping = homeWithLink("looping", ".dmbench");

        assert.deepStrictEqual(
          throwawayFolderAt(folder, dangling),
          Option.some(realpathSync(folder)),
        );
        assert.isTrue(Option.isNone(throwawayFolderAt(join(dangling, ".dmbench"), dangling)));
        assert.isTrue(Option.isNone(throwawayFolderAt(folder, looping)));
      }),
  );

  it.effect("ends at once, starting no Host, where its folder is refused", () =>
    Effect.gen(function* () {
      const file = join(yield* throwawayDataFolder, "a-file");
      writeFileSync(file, "");
      const childOfAFile = join(file, "a-folder");
      const exit = yield* Effect.exit(killableHost(childOfAFile));

      assert.include(
        Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "",
        "runs only on an existing throwaway folder",
      );
    }),
  );

  it.effect("ends at once, starting no Host, where it is not told what stands still in it", () =>
    Effect.gen(function* () {
      const folder = yield* throwawayDataFolder;
      const ended = ["", "theStreamAskd"].map((standsStill) =>
        spawnSync(
          process.execPath,
          [join(import.meta.dirname, "killable-host.ts"), folder, standsStill],
          { encoding: "utf8", timeout: 20_000 },
        ),
      );

      for (const { status, stderr, stdout } of ended) {
        assert.strictEqual(status, 2);
        assert.include(stderr, "told what stands still in it");
        assert.strictEqual(stdout, "");
      }
    }),
  );

  it("is ready only at an endpoint of a Host on loopback", () => {
    for (const url of [
      "ws://127.0.0.1:1/connection",
      "ws://localhost:80/connection",
      "ws://[::1]:65535/connection",
    ]) {
      assert.strictEqual(told(url), url);
    }
    for (const url of [
      "",
      "wss://127.0.0.1:4000/connection",
      "ws://192.168.0.1:4000/connection",
      "ws://127.0.0.1.example.com:4000/connection",
      "ws://127.0.0.1/connection",
      "ws://127.0.0.1:0/connection",
      "ws://127.0.0.1:65536/connection",
      "ws://127.0.0.1:99999/connection",
      "ws://127.0.0.1:4000/",
      "ws://127.0.0.1:4000/wrong",
      "ws://127.0.0.1:4000/connection/more",
      "ws://127.0.0.1:4000/connection?more",
    ]) {
      assert.isNull(told(url), url);
    }
  });
});
