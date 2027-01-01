import { Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { HostId } from "../shapes.ts";
import { nothingHeld } from "./held.ts";
import { connecting, onceReachedAgain } from "./window-state.ts";
import type { Problem, WindowState } from "./window-state.ts";

const refusedWith = (refusal: Option.Option<Problem>): WindowState => ({
  _tag: "Connected",
  hostId: HostId.make("a-host"),
  harness: null,
  held: nothingHeld,
  open: Option.none(),
  settings: Option.some({ _tag: "Bench" }),
  refusal,
});

describe("the Window's state once the connection to the Host is open again", () => {
  it("says no more that the Host cannot be reached, and is otherwise as it was", () => {
    expect(onceReachedAgain(refusedWith(Option.some({ _tag: "HostUnreachable" })))).toEqual(
      refusedWith(Option.none()),
    );
  });

  it.each<Problem>([
    { _tag: "HostRefused", detail: "No such folder." },
    { _tag: "RequestIdUsed" },
    { _tag: "ProjectGone" },
    { _tag: "RenameRefused", reason: "titleEmpty" },
    { _tag: "NotCopied" },
  ])("keeps saying $_tag, which the connection did not cause", (problem) => {
    const state = refusedWith(Option.some(problem));

    expect(onceReachedAgain(state)).toBe(state);
  });

  it("is the same where it says nothing, and before the Window was ever connected", () => {
    const quiet = refusedWith(Option.none());
    const unreachable: WindowState = {
      _tag: "Unreachable",
      problem: { _tag: "HostUnreachable" },
    };

    expect(onceReachedAgain(quiet)).toBe(quiet);
    expect(onceReachedAgain(connecting)).toBe(connecting);
    expect(onceReachedAgain(unreachable)).toBe(unreachable);
  });
});
