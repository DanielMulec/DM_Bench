import { dateAndTime, text } from "@dm-bench/core/texts";
import type { TextKey } from "@dm-bench/core/texts";
import { modelOption, thinkingLevelOption } from "@dm-bench/core/shapes";
import type {
  HarnessDescription,
  NotSentReason,
  StopReason,
  TurnEnd as SavedTurnEnd,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@dm-bench/ui/code-block";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";
import type { ReactNode } from "react";

/** What a notice offers: a new Session in the open Session's Project, opened at once. */
export interface NoticeActions {
  readonly startSession: () => void;
  /** Whether a new Session is being started, during which the offer takes nothing more. */
  readonly starting: boolean;
}

const Divider = ({
  reason,
  words,
  children,
}: {
  readonly reason: string;
  readonly words: string | null;
  readonly children: string;
}) => (
  <div
    data-turn-end={reason}
    className="my-3 flex flex-col gap-1 text-[13px] text-muted-foreground"
  >
    <div className="flex items-center gap-3">
      <span aria-hidden className="h-px flex-1 bg-border" />
      <p className="text-center text-balance">{children}</p>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
    {words === null ? null : (
      <p className="text-center whitespace-pre-wrap wrap-anywhere">{words}</p>
    )}
  </div>
);

const AlertCard = ({
  tone,
  children,
  ...data
}: {
  readonly tone: "error" | "attention";
  readonly children: ReactNode;
  readonly "data-turn-end": string;
  readonly "data-stop-reason"?: string;
}) => (
  <div
    {...data}
    className={cn(
      "my-2 flex gap-3 rounded-xl border px-3.5 py-3 text-sm",
      tone === "error" ? "border-removed/35" : "border-waiting/40",
    )}
  >
    <TriangleAlertIcon
      aria-hidden
      className={cn("mt-0.5 size-4 shrink-0", tone === "error" ? "text-removed" : "text-waiting")}
    />
    <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
  </div>
);

const HarnessWords = ({ words }: { readonly words: string | null }) =>
  words === null ? null : (
    <p className="text-[13px] whitespace-pre-wrap wrap-anywhere text-muted-foreground">{words}</p>
  );

const dividerTexts = {
  interrupted: "session.turn.stopped",
  hostStopped: "session.turn.cut",
} as const satisfies Record<string, TextKey>;

const pickedOption = (option: string): string => {
  switch (option) {
    case modelOption:
      return text("session.queue.notSent.option", { option: text("session.model") });
    case thinkingLevelOption:
      return text("session.queue.notSent.option", { option: text("session.thinkingLevel") });
    default:
      return text("session.queue.notSent.otherOption");
  }
};

const notSentText = (why: NotSentReason): string => {
  switch (why._tag) {
    case "HeldBack":
      return text("session.queue.notSent.heldBack", { command: why.command });
    case "ModeNotRunnable":
      return text("session.queue.notSent.permissionMode", {
        mode: text(`session.permissionMode.${why.permissionMode}`),
      });
    case "OptionNotDeclared":
      return pickedOption(why.option);
    case "PlanNotDeclared":
      return text("session.queue.notSent.plan");
    case "ImagesNotRead":
      return text(`session.refused.${why.refusal}`);
  }
};

const noticeOf = (stop: StopReason, harness: HarnessDescription) => {
  switch (stop._tag) {
    case "HarnessMissing":
      return {
        sentence: text("session.notice.harnessMissing", { harness: harness.name }),
        command: harness.installCommand,
        offersNewSession: false,
        tone: "attention",
      } as const;
    case "NotSignedIn":
      return {
        sentence: text("session.notice.notSignedIn", { harness: harness.name }),
        command: harness.signInCommand,
        offersNewSession: false,
        tone: "attention",
      } as const;
    case "UsageLimit":
      return {
        sentence: text("session.notice.usageLimit", {
          harness: harness.name,
          resetsAt: dateAndTime(stop.resetsAt),
        }),
        command: null,
        offersNewSession: false,
        tone: "attention",
      } as const;
    case "ConversationGone":
      return {
        sentence: text("session.notice.conversationGone", {
          harness: harness.name,
          setting: harness.conversationRetentionSetting,
        }),
        command: null,
        offersNewSession: true,
        tone: "error",
      } as const;
  }
};

const Notice = ({
  stop,
  harness,
  words,
  actions,
}: {
  readonly stop: StopReason;
  readonly harness: HarnessDescription;
  readonly words: string | null;
  readonly actions: NoticeActions;
}) => {
  const { command, offersNewSession, sentence, tone } = noticeOf(stop, harness);
  return (
    <AlertCard tone={tone} data-turn-end="failed" data-stop-reason={stop._tag}>
      <p className="text-pretty">{sentence}</p>
      {command === null ? null : (
        <CodeBlock>
          <CodeBlockActions shown>
            <CodeBlockCopyButton
              value={command}
              label={text("session.copy")}
              copiedLabel={text("session.copied")}
            />
          </CodeBlockActions>
          <CodeBlockContent className="pr-10">{command}</CodeBlockContent>
        </CodeBlock>
      )}
      <HarnessWords words={words} />
      {offersNewSession ? (
        <Button
          type="button"
          size="sm"
          className="self-start"
          disabled={actions.starting}
          onClick={actions.startSession}
        >
          {text("session.notice.newSession")}
        </Button>
      ) : null}
    </AlertCard>
  );
};

/**
 * Why a Turn that did not complete ended, the Harness's own words beside DM Bench's: for a known
 * reason and a described Harness, a notice that names the way out; else the end as it is. A
 * notice runs no command and changes no setting, and nothing is sent again by itself.
 */
export const EndOfTurn = ({
  end,
  harness,
  actions,
}: {
  readonly end: SavedTurnEnd;
  readonly harness: HarnessDescription | null;
  readonly actions: NoticeActions;
}) => {
  if (end.notSent !== null) {
    return (
      <AlertCard tone="error" data-turn-end="failed">
        <p className="text-pretty">{notSentText(end.notSent)}</p>
      </AlertCard>
    );
  }
  if (end.stopReason !== null && harness !== null) {
    return <Notice stop={end.stopReason} harness={harness} words={end.message} actions={actions} />;
  }
  switch (end.reason) {
    case "completed":
      return null;
    case "interrupted":
    case "hostStopped":
      return (
        <Divider reason={end.reason} words={end.message}>
          {text(dividerTexts[end.reason])}
        </Divider>
      );
    case "failed":
      return (
        <AlertCard tone="error" data-turn-end="failed">
          <p>
            {text(end.message === null ? "session.turn.failedWithoutWords" : "session.turn.failed")}
          </p>
          <HarnessWords words={end.message} />
        </AlertCard>
      );
  }
};
