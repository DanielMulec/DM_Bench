import { text } from "@dm-bench/core/texts";
import { Turn, TurnConversation, TurnId } from "@dm-bench/core/shapes";
import type { PermissionMode } from "@dm-bench/core/shapes";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { failedRequestText, notSent } from "./failed-requests.ts";

const runningIn = (permissionMode: PermissionMode | null) =>
  new Turn({
    id: TurnId.make("a-turn"),
    conversation: new TurnConversation({
      id: "a-conversation",
      harness: "a-harness",
      conversationId: null,
    }),
    startedAt: DateTime.makeUnsafe(0),
    end: null,
    usage: null,
    permissionMode,
  });

const refused = { _tag: "Refused", reason: "permissionModeChanged" } as const;

describe("what the session view says of a message refused for the running Turn's Permission Mode", () => {
  it("says the Turn runs in a different Permission Mode when the Turn's mode was known as it was sent", () => {
    expect(failedRequestText(notSent(refused, runningIn("fullAccess")))).toBe(
      text("session.refused.permissionModeChanged"),
    );
  });

  it("says the Turn's Permission Mode could not be confirmed when it was not known as it was sent, whatever the record holds later", () => {
    const failed = notSent(refused, runningIn(null));

    expect(failed).toEqual({ _tag: "NotSent", why: refused, turnModeUnknown: true });
    expect(failedRequestText(failed)).toBe(text("session.refused.permissionModeUnknown"));
  });

  it("says the Turn runs in a different Permission Mode when the session view held no running Turn as it was sent", () => {
    expect(failedRequestText(notSent(refused, undefined))).toBe(
      text("session.refused.permissionModeChanged"),
    );
  });
});
