import { Button } from "@dm-bench/ui/button";
import { TriangleAlertIcon, XIcon } from "@dm-bench/ui/icons";
import { Option } from "effect";
import { useState } from "react";

import type { Problem, WindowState } from "../client.ts";
import { text } from "../texts.ts";

const renameRefusalTexts = {
  titleEmpty: "problem.renameRefused.titleEmpty",
  sessionNotFound: "problem.renameRefused.sessionNotFound",
} as const;

export const problemText = (problem: Problem): string => {
  switch (problem._tag) {
    case "NoShellChannel":
      return text("problem.noShellChannel");
    case "ShellFailed":
      return text("problem.shellFailed", { detail: problem.detail });
    case "HostRefused":
      return text("problem.hostRefused", { detail: problem.detail });
    case "RequestIdUsed":
      return text("problem.requestIdUsed");
    case "ProjectGone":
      return text("problem.projectGone");
    case "RenameRefused":
      return text(renameRefusalTexts[problem.reason]);
    case "NotCopied":
      return text("problem.notCopied");
    case "HostUnreachable":
      return text("problem.hostUnreachable", { detail: problem.detail });
  }
};

/** Why the last thing the user asked for did not happen, until the user dismisses it. */
export const Refusal = ({ state }: { readonly state: WindowState }) => {
  const [dismissed, setDismissed] = useState<Problem | undefined>(undefined);
  if (state._tag !== "Connected" || Option.isNone(state.refusal)) {
    return null;
  }
  const problem = state.refusal.value;
  return problem === dismissed ? null : (
    <div
      role="alert"
      className="fixed top-14 left-1/2 z-40 flex w-max max-w-[min(34rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-2.5 rounded-xl border border-destructive/30 bg-popover py-2 pr-2 pl-3.5 text-sm text-popover-foreground shadow-lg"
    >
      <TriangleAlertIcon aria-hidden className="mt-1 size-4 shrink-0 text-destructive" />
      <p className="min-w-0 flex-1 py-0.5 text-pretty">{problemText(problem)}</p>
      <Button
        variant="ghost"
        size="icon-xs"
        className="mt-0.5"
        aria-label={text("frame.dismiss")}
        title={text("frame.dismiss")}
        onClick={() => setDismissed(problem)}
      >
        <XIcon />
      </Button>
    </div>
  );
};
