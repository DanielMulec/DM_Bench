import { text } from "@dm-bench/core/texts";
import type { ItemClosing } from "@dm-bench/core/shapes";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import { Bubble as BubbleShape, BubbleContent } from "@dm-bench/ui/bubble";
import { Message, MessageContent } from "@dm-bench/ui/message";
import type { ReactNode } from "react";

/**
 * How a message stands: on its way to the Host, saved, or saved and never taken by the
 * Harness, because its Turn ended or was stopped first.
 */
type BubbleState = "sending" | "saved" | "notTaken";

/**
 * How a saved message stands, by how its Session Item closed. One that DM Bench's stop cut
 * says nothing of its own: its Turn says that it was cut.
 */
export const bubbleStateOf = (closing: ItemClosing | null): BubbleState =>
  closing === "interrupted" ? "notTaken" : "saved";

/**
 * A message of the user's, shown by its `state` as sending, saved, or never taken by the
 * Harness; one never taken says so in place of `sentInto`. A message that begins with a Slash
 * Command is set in the monospace font. Its `images` stand above the bubble, and a message
 * without text, or with whitespace alone, has no bubble.
 */
export const Bubble = ({
  id,
  state,
  sentInto,
  images,
  children,
}: {
  readonly id: string;
  readonly state: BubbleState;
  /** The message's images, drawn above its bubble. */
  readonly images?: ReactNode;
  /**
   * For a message sent into a running Turn, the line under it that says so; undefined for
   * one that started a Turn.
   */
  readonly sentInto?: string | undefined;
  readonly children: string;
}) => {
  const caption = state === "notTaken" ? text("session.message.notTaken") : sentInto;
  return (
    <Message
      align="end"
      data-item-id={id}
      data-kind="UserMessage"
      data-state={state}
      className="pt-4 pb-2"
    >
      <MessageContent className="items-end gap-1.5">
        {images}
        {children.trim() === "" ? null : (
          <BubbleShape
            align="end"
            variant={state === "notTaken" ? "outline" : "muted"}
            className="group-data-[state=sending]/message:opacity-70"
          >
            <BubbleContent
              className={startsWithSlashCommand(children) ? "font-mono text-[13px]" : undefined}
            >
              {children}
            </BubbleContent>
          </BubbleShape>
        )}
        {caption === undefined ? null : (
          <p className="max-w-[85%] px-1 text-right text-xs text-pretty text-muted-foreground">
            {caption}
          </p>
        )}
      </MessageContent>
    </Message>
  );
};
