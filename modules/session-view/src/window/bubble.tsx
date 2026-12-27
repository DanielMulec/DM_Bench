import { text } from "@dm-bench/core/texts";
import type { ItemClosing } from "@dm-bench/core/shapes";
import { Bubble as BubbleShape, BubbleContent } from "@dm-bench/ui/bubble";
import { Message, MessageContent } from "@dm-bench/ui/message";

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
 * A message of the user's, as a bubble on the right: one that started a Turn, or one sent
 * into a running Turn, which stands where it was sent with a line under it that says so.
 * Until the Host's copy takes its place under the same id, it is shown as sending; a message
 * the Harness never took is drawn apart, as an outline, and says so.
 */
export const Bubble = ({
  id,
  state,
  sentInto,
  children,
}: {
  readonly id: string;
  readonly state: BubbleState;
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
        <BubbleShape
          align="end"
          variant={state === "notTaken" ? "outline" : "muted"}
          className="group-data-[state=sending]/message:opacity-70"
        >
          <BubbleContent>{children}</BubbleContent>
        </BubbleShape>
        {caption === undefined ? null : (
          <p className="max-w-[85%] px-1 text-right text-xs text-pretty text-muted-foreground">
            {caption}
          </p>
        )}
      </MessageContent>
    </Message>
  );
};
