import { text } from "@dm-bench/core/texts";
import type { PermissionMode, SessionItem, SessionItemId } from "@dm-bench/core/shapes";
import { cn } from "@dm-bench/ui/class-names";
import { RotateCwIcon, TriangleAlertIcon } from "@dm-bench/ui/icons";
import type { ReactNode } from "react";

import { itemData } from "./item-data.ts";

// Drawn as Variant A draws a quiet notice: small and muted, with its icon in the muted colour (#10).
const QuietNotice = ({
  marker,
  className,
  children,
}: {
  readonly marker:
    | { readonly "data-held-back": string }
    | { readonly "data-next-message-mode": PermissionMode }
    | ReturnType<typeof itemData>;
  readonly className: string;
  readonly children: ReactNode;
}) => (
  <p
    role="status"
    {...marker}
    className={cn(
      "flex items-start gap-2 text-[13px] text-pretty text-muted-foreground",
      className,
    )}
  >
    <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    {children}
  </p>
);

/** The notice for a command DM Bench holds back, named without its slash. */
export const HeldBackNotice = ({ command }: { readonly command: string }) => (
  <QuietNotice marker={{ "data-held-back": command }} className="px-3">
    {text("session.commandHeldBack", { command })}
  </QuietNotice>
);

export const NextMessageModeNotice = ({ mode }: { readonly mode: PermissionMode }) => (
  <QuietNotice marker={{ "data-next-message-mode": mode }} className="px-3">
    {text("session.permissionMode.nextMessage", {
      mode: text(`session.permissionMode.${mode}`),
    })}
  </QuietNotice>
);

/** The line in the conversation for an answer that the Harness did not confirm. */
export const AnswerUnconfirmedLine = ({
  item,
  turnRuns,
}: {
  readonly item: SessionItem;
  /** Whether its Turn still runs, which the user can then stop. */
  readonly turnRuns: boolean;
}) => (
  <QuietNotice marker={itemData(item)} className="my-2">
    {text(turnRuns ? "session.answerUnconfirmed.turnRuns" : "session.answerUnconfirmed")}
  </QuietNotice>
);

/** The line in the conversation where DM Bench asked the Harness to go on with a cut Turn. */
export const ContinuedLine = ({ id }: { readonly id: SessionItemId }) => (
  <p
    data-item-id={id}
    data-kind="ContinuationMessage"
    className="mt-2 flex items-start gap-2 text-[13px] text-pretty text-muted-foreground"
  >
    <RotateCwIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    {text("session.continued")}
  </p>
);
