import { describe, expect, it } from "vite-plus/test";

import { withClearedEditKept, withSomeAlreadySent } from "./queue-outcomes.ts";

describe("what is told of a Clear all", () => {
  it("says both that a message had been sent and that the edit was kept, whichever became known first", () => {
    expect(withClearedEditKept(withSomeAlreadySent(undefined))).toBe("someAlreadySentEditKept");
    expect(withSomeAlreadySent(withClearedEditKept(undefined))).toBe("someAlreadySentEditKept");
  });

  it("says one of them where the other did not happen", () => {
    expect(withClearedEditKept(undefined)).toBe("clearedEditKept");
    expect(withSomeAlreadySent(undefined)).toBe("someAlreadySent");
  });

  it.each(["editedOneSent", "editKept", "editDropped"] as const)(
    "leaves what %s says of the edited message, which was the one sent",
    (told) => {
      expect(withSomeAlreadySent(told)).toBe(told);
    },
  );
});
