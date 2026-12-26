/**
 * A message of the user's, as a bubble on the right: one that started a Turn, or one sent
 * into a running Turn, which stands where it was sent. Until the Host's copy takes its place
 * under the same id, it is shown as sending; a message the Harness never took says so.
 */
import { text } from "@dm-bench/core/texts";
import type { ItemClosing } from "@dm-bench/core/shapes";
import { Message, MessageContent } from "@dm-bench/ui/message";

/**
 * How a message stands: on its way to the Host, saved, or saved and never taken by the
 * Harness, because its Turn ended first or DM Bench stopped before the Harness took it.
 */
type BubbleState = "sending" | "saved" | "notTaken" | "cancelled";

/** How a saved message stands, by how its Session Item closed. */
export const bubbleStateOf = (closing: ItemClosing | null): BubbleState => {
  switch (closing) {
    case "interrupted":
      return "notTaken";
    case "cancelled":
      return "cancelled";
    default:
      return "saved";
  }
};

const notTakenTexts = {
  notTaken: "session.message.notTaken",
  cancelled: "session.message.cancelled",
} as const;

export const Bubble = ({
  id,
  state,
  children,
}: {
  readonly id: string;
  readonly state: BubbleState;
  readonly children: string;
}) => (
  <Message align="end" data-item-id={id} data-kind="UserMessage" data-state={state}>
    <MessageContent>
      <div className="max-w-[80%] self-end rounded-2xl bg-muted px-3 py-2 whitespace-pre-wrap group-data-[state=sending]/message:opacity-70">
        {children}
      </div>
      {state === "notTaken" || state === "cancelled" ? (
        <p className="self-end text-xs text-muted-foreground">{text(notTakenTexts[state])}</p>
      ) : null}
    </MessageContent>
  </Message>
);
