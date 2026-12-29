import { text } from "@dm-bench/core/texts";
import type { PermissionMode } from "@dm-bench/core/shapes";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";
import type { ReactNode } from "react";

// Drawn as Variant A draws a quiet notice: small and muted, with its icon in the muted colour (#10).
const QuietNotice = ({
  marker,
  children,
}: {
  readonly marker:
    | { readonly "data-held-back": string }
    | { readonly "data-next-message-mode": PermissionMode };
  readonly children: ReactNode;
}) => (
  <p
    role="status"
    {...marker}
    className="flex items-start gap-2 px-3 text-[13px] text-pretty text-muted-foreground"
  >
    <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    {children}
  </p>
);

/** The notice for a command DM Bench holds back, named without its slash. */
export const HeldBackNotice = ({ command }: { readonly command: string }) => (
  <QuietNotice marker={{ "data-held-back": command }}>
    {text("session.commandHeldBack", { command })}
  </QuietNotice>
);

/**
 * The notice for a Permission Mode another than the running Turn runs in, in Orca's
 * words (`references/orca/src/shared/native-chat/transcript/notices/agent-permission-next-message-notice.ts:14`).
 */
export const NextMessageModeNotice = ({ mode }: { readonly mode: PermissionMode }) => (
  <QuietNotice marker={{ "data-next-message-mode": mode }}>
    {text("session.permissionMode.nextMessage", {
      mode: text(`session.permissionMode.${mode}`),
    })}
  </QuietNotice>
);
