import { describe, expect, it } from "vite-plus/test";

import { HostId, SessionId, WholeList } from "../../shapes.ts";
import { makeListedSessions } from "./listed-sessions.ts";

describe("the Sessions that a Host's list holds", () => {
  it("takes no Session of one Host for one of another, whose ids join to the same text", () => {
    const kept = { hostId: HostId.make("h"), sessionId: SessionId.make("s/t") };
    const omitted = { hostId: HostId.make("h/s"), sessionId: SessionId.make("t") };
    const sessions = makeListedSessions();

    sessions.follow(omitted.hostId, WholeList.make({ projects: [] }), [kept, omitted]);

    expect(sessions.isGone(omitted)).toBe(true);
    expect(sessions.isGone(kept)).toBe(false);
  });
});
