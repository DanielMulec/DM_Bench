import type { BackgroundTaskKind } from "@dm-bench/core/shapes";
import type { TextKey } from "@dm-bench/core/texts";
import { cn } from "@dm-bench/ui/class-names";
import { SquareTerminalIcon } from "@dm-bench/ui/icons";

const kinds = {
  command: { text: "session.task.command", Icon: SquareTerminalIcon },
} as const satisfies Record<
  BackgroundTaskKind,
  { readonly text: TextKey; readonly Icon: typeof SquareTerminalIcon }
>;

/** The text that names a kind of Background Task. */
export const kindText = (kind: BackgroundTaskKind) => kinds[kind].text;

/** The icon of a kind of Background Task, muted. */
export const KindIcon = ({
  kind,
  className,
}: {
  readonly kind: BackgroundTaskKind;
  readonly className?: string;
}) => {
  const { Icon } = kinds[kind];
  return <Icon aria-hidden className={cn("shrink-0 text-muted-foreground", className)} />;
};
