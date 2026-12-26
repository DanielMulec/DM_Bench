/**
 * A Harness Request that waits for the user's answer, drawn in the place of the message box:
 * what the Harness asks, with the Harness's own words beside DM Bench's, its answers, and
 * Stop, which ends the whole Turn.
 */
import { text } from "@dm-bench/core/texts";
import { Allow, Deny } from "@dm-bench/core/shapes";
import type { Permission, RequestAnswer, SessionItem } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { useState } from "react";

export interface RequestCardProps {
  readonly item: SessionItem;
  readonly permission: Permission;
  /** What the subagent that asks was asked to do, or null when the main agent asks. */
  readonly subagentTask: string | null;
  /** Whether an answer or a stop is on its way, so that the card takes no second one. */
  readonly busy: boolean;
  readonly onAnswer: (answer: RequestAnswer) => void;
  readonly onStop: () => void;
}

/** The card of a permission: the tool and what it was asked, Allow, Deny with words, Stop. */
export const RequestCard = ({
  busy,
  item,
  onAnswer,
  onStop,
  permission,
  subagentTask,
}: RequestCardProps) => {
  const [words, setWords] = useState("");
  return (
    <section
      aria-label={text("session.request")}
      data-request={item.id}
      {...(item.subagent === null ? null : { "data-subagent": item.subagent.id })}
      className="flex flex-col gap-2 rounded-xl border border-border p-3"
    >
      {subagentTask === null ? null : (
        <p className="text-xs font-medium text-muted-foreground">
          {text("session.subagent", { task: subagentTask })}
        </p>
      )}
      <h2 className="text-sm font-medium">
        {text("session.request.permission", { tool: permission.tool })}
      </h2>
      <p className="font-mono text-xs break-all whitespace-pre-wrap">{permission.asked}</p>
      {permission.sentence === null ? null : <p className="text-sm">{permission.sentence}</p>}
      {permission.reason === null ? null : (
        <p className="text-sm text-muted-foreground">
          {text("session.request.reason", { reason: permission.reason })}
        </p>
      )}
      {permission.blockedPath === null ? null : (
        <p className="text-sm text-muted-foreground">
          {text("session.request.blockedPath", { path: permission.blockedPath })}
        </p>
      )}
      <input
        aria-label={text("session.request.words")}
        placeholder={text("session.request.words")}
        value={words}
        onChange={(event) => setWords(event.target.value)}
        className="rounded-md border border-border bg-transparent px-2 py-1 text-sm outline-none"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onStop}>
          {text("session.stop")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => onAnswer(new Deny({ words: words.trim().length === 0 ? null : words }))}
        >
          {text("session.request.deny")}
        </Button>
        <Button type="button" disabled={busy} onClick={() => onAnswer(new Allow({}))}>
          {text("session.request.allow")}
        </Button>
      </div>
    </section>
  );
};
