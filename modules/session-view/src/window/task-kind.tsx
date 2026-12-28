import type { BackgroundTaskKind } from "@dm-bench/core/shapes";
import type { TextKey } from "@dm-bench/core/texts";
import { cn } from "@dm-bench/ui/class-names";
import { BotIcon, EyeIcon, SquareTerminalIcon, WorkflowIcon } from "@dm-bench/ui/icons";

const kinds = {
  command: {
    text: "session.task.command",
    reportedBack: "session.reportedBack.command",
    after: "session.changes.after.command",
    Icon: SquareTerminalIcon,
  },
  subagent: {
    text: "session.task.subagent",
    reportedBack: "session.reportedBack.subagent",
    after: "session.changes.after.subagent",
    Icon: BotIcon,
  },
  workflowRun: {
    text: "session.task.workflowRun",
    reportedBack: "session.reportedBack.workflowRun",
    after: "session.changes.after.workflowRun",
    Icon: WorkflowIcon,
  },
  watch: {
    text: "session.task.watch",
    reportedBack: "session.reportedBack.watch",
    after: "session.changes.after.watch",
    Icon: EyeIcon,
  },
} as const satisfies Record<
  BackgroundTaskKind,
  {
    readonly text: TextKey;
    readonly reportedBack: TextKey;
    readonly after: TextKey;
    readonly Icon: typeof SquareTerminalIcon;
  }
>;

/** The text that names a kind of Background Task. */
export const kindText = (kind: BackgroundTaskKind) => kinds[kind].text;

/** The line a Turn folds behind that a Background Task of the kind opened. */
export const reportedBackText = (kind: BackgroundTaskKind) => kinds[kind].reportedBack;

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

/** The diff panel's label of a Turn that a Background Task of the kind opened. */
export const afterText = (kind: BackgroundTaskKind) => kinds[kind].after;
