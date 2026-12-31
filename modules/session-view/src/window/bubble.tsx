import { text } from "@dm-bench/core/texts";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import { Bubble as BubbleShape, BubbleContent } from "@dm-bench/ui/bubble";
import { Message, MessageContent } from "@dm-bench/ui/message";
import type { ReactNode } from "react";

/** Only `notSent` says anything of a message's delivery; one in doubt says nothing, as in Orca (#99). */
type BubbleState = "sending" | "saved" | "notSent";

/**
 * A message of the user's, with a line under it where it was not sent or went into a Turn. A
 * message that begins with a Slash Command is set in the monospace font, and one without text, or
 * with whitespace alone, has no bubble, only its `images`.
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
  const caption = state === "notSent" ? text("session.message.notSent") : sentInto;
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
            variant={state === "notSent" ? "outline" : "muted"}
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
