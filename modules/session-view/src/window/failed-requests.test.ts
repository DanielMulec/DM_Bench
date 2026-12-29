import { text } from "@dm-bench/core/texts";
import { describe, expect, it } from "vite-plus/test";

import { failedRequestText } from "./failed-requests.ts";

const refused = (turnModeUnknown: boolean) =>
  ({
    _tag: "NotSent",
    why: { _tag: "Refused", reason: "permissionModeChanged", turnModeUnknown },
  }) as const;

describe("what the session view says of a message refused for the running Turn's Permission Mode", () => {
  it("says the Turn runs in a different Permission Mode when the Turn's mode was known as the refusal arrived", () => {
    expect(failedRequestText(refused(false))).toBe(text("session.refused.permissionModeChanged"));
  });

  it("says the Turn's Permission Mode could not be confirmed when it was not known as the refusal arrived, whatever the record holds later", () => {
    expect(failedRequestText(refused(true))).toBe(text("session.refused.permissionModeUnknown"));
  });
});
