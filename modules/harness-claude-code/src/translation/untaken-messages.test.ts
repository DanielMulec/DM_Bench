import { assert, describe, it } from "@effect/vitest";
import { randomUUID } from "node:crypto";

import { noteOf } from "../test-support/hand-overs.ts";
import { UntakenMessages } from "./untaken-messages.ts";

describe("the start notes of the user's messages", () => {
  it("are kept for no message that Claude Code took before, so that one handed in anew under its id can be dropped", () => {
    const id = randomUUID();
    const messages = new UntakenMessages(id);

    const taken = messages.taken(id);
    messages.dropped(noteOf(id, "started"));
    messages.sentIntoTheTurn(id);

    assert.isTrue(taken);
    assert.deepStrictEqual(messages.dropped(noteOf(id, "cancelled")), { id, isFirst: false });
  });

  it("go once Claude Code took the message, and stay while it has not, also after its Turn", () => {
    const [ended, further] = [randomUUID(), randomUUID()];
    const messages = new UntakenMessages(ended);
    messages.sentIntoTheTurn(further);
    messages.dropped(noteOf(ended, "started"));
    messages.dropped(noteOf(further, "started"));
    messages.turnOver();

    const dropped = messages.dropped(noteOf(ended, "cancelled"));
    messages.taken(further);
    messages.sentIntoTheTurn(further);

    assert.isUndefined(dropped);
    assert.deepStrictEqual(messages.dropped(noteOf(further, "cancelled")), {
      id: further,
      isFirst: false,
    });
  });
});
