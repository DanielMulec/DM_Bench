import { describe, expect, it } from "vite-plus/test";

import { startFailureText } from "./start-failure.ts";

describe("the error box of a start that failed", () => {
  it("names the reason, the Host's last words, the copy's version and the log", () => {
    expect(
      startFailureText({
        reason: "The Host ended with 1 before it gave out its address.",
        lastWords:
          'The database holds migration 99 "from-the-future", which this DM Bench does not know.',
        version: "0.1.0-local.1767000000000.0123456789ab",
        log: "/tmp/data/dm-bench.log",
      }),
    ).toBe(
      [
        "The Host ended with 1 before it gave out its address.",
        "",
        "What the Host said last:",
        'The database holds migration 99 "from-the-future", which this DM Bench does not know.',
        "",
        "DM Bench 0.1.0-local.1767000000000.0123456789ab",
        "The log: /tmp/data/dm-bench.log",
      ].join("\n"),
    );
  });

  it("leaves out last words the Host did not say and a log that is not kept", () => {
    for (const lastWords of [undefined, ""]) {
      expect(
        startFailureText({
          reason: "Chromium named no port.",
          lastWords,
          version: "0.1.0",
          log: undefined,
        }),
      ).toBe("Chromium named no port.\n\nDM Bench 0.1.0");
    }
  });
});
