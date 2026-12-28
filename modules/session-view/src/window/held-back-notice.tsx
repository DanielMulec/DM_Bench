import { text } from "@dm-bench/core/texts";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";

/**
 * The notice above the message box for a command DM Bench holds back, named without its slash:
 * it is not available in DM Bench yet, and a new Session gives a fresh conversation. It is
 * drawn as Variant A draws a quiet notice, with its icon in the muted colour (#10).
 */
export const HeldBackNotice = ({ command }: { readonly command: string }) => (
  <p
    role="status"
    data-held-back={command}
    className="flex items-start gap-2 px-3 text-[13px] text-pretty text-muted-foreground"
  >
    <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
    {text("session.commandHeldBack", { command })}
  </p>
);
