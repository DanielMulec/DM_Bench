import { text } from "@dm-bench/core/texts";
import type { HarnessDescription, SettingsChange, SettingsOfSession } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ArrowUpIcon, SquareIcon } from "@dm-bench/ui/icons";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { ModeControls, OptionControls } from "./settings-controls.tsx";
import { useSlashMenu } from "./slash-menu.tsx";

const placeholderOf = (
  harness: HarnessDescription | null,
  running: boolean,
  slashCommands: boolean,
): string => {
  if (harness === null) {
    return text("session.messageBox");
  }
  if (running) {
    return harness.capabilities.includes("messageWhileTurnRuns")
      ? text("session.messageBox.placeholderWhileWorking", { harness: harness.name })
      : text("session.messageBox.placeholder", { harness: harness.name });
  }
  return slashCommands
    ? text("session.messageBox.placeholderWithSlashCommands", { harness: harness.name })
    : text("session.messageBox.placeholder", { harness: harness.name });
};

const LockableSettingsGroup = ({
  lockedBecause,
  onReach,
  children,
}: {
  readonly lockedBecause: string | undefined;
  readonly onReach: (lockedBecause: string) => void;
  readonly children: ReactNode;
}) => (
  <div
    className="flex min-w-0 flex-wrap items-center gap-0.5"
    title={lockedBecause}
    onPointerDown={lockedBecause === undefined ? undefined : () => onReach(lockedBecause)}
  >
    {children}
  </div>
);

const SendOrStop = ({
  empty,
  running,
  sendable,
  onStop,
}: {
  readonly empty: boolean;
  readonly running: boolean;
  readonly sendable: boolean;
  readonly onStop: () => void;
}) => (
  <>
    {running ? (
      <Button
        type="button"
        variant={empty ? "default" : "outline"}
        size="icon-sm"
        className="ml-1 rounded-full"
        aria-label={text("session.stop")}
        title={text("session.stop")}
        onClick={onStop}
      >
        <SquareIcon aria-hidden className="size-3 fill-current" />
      </Button>
    ) : null}
    {running && empty ? null : (
      <Button
        type="submit"
        size="icon-sm"
        className="ml-1 rounded-full"
        aria-label={text("session.send")}
        title={text("session.send")}
        disabled={!sendable}
      >
        <ArrowUpIcon aria-hidden />
      </Button>
    )}
  </>
);

/**
 * The message box, with the controls of what the Session is set to. While a Turn runs, and
 * only then, Stop shows. Send is disabled while nothing is written, while the message is `held`
 * and while `settling`. While a Turn runs, what the Session is set to is locked, and while only
 * Background Tasks run (`tasksOpen`), the Harness Options, each with the reason on hover. Above
 * the box shows why the message is `held`, or else, once the user reaches for a locked control,
 * why it is locked, and below that what is `docked` onto the box, with the menu of the Slash
 * Commands the Harness declares above it while it is open, which takes the keys it handles
 * before `onKeyDown`.
 */
export const MessageBox = ({
  docked,
  draft,
  harness,
  held,
  onDraft,
  onKeyDown,
  onSettings,
  onStop,
  running,
  settings,
  settling,
  tasksOpen,
}: {
  /** What stands right atop the box, such as the Session's todo list. */
  readonly docked: ReactNode;
  readonly draft: string;
  readonly harness: HarnessDescription | null;
  /** Why the message is not sent now, when it is not. */
  readonly held: string | undefined;
  readonly onDraft: (draft: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onSettings: (change: SettingsChange) => void;
  readonly onStop: () => void;
  readonly running: boolean;
  /** What the Session is set to, once the Host has told it. */
  readonly settings: SettingsOfSession | undefined;
  /** Whether a change of what the Session is set to is on its way, which a message waits for. */
  readonly settling: boolean;
  /** Whether a Background Task of the Session is open. */
  readonly tasksOpen: boolean;
}) => {
  const empty = draft.trim().length === 0;
  const lockedBecause = running ? text("session.settings.turnRunning") : undefined;
  const optionsLockedBecause =
    lockedBecause ?? (tasksOpen ? text("session.settings.backgroundTasksRunning") : undefined);
  const [reachedLocked, setReachedLocked] = useState<string | undefined>(undefined);
  if (reachedLocked !== undefined && reachedLocked !== optionsLockedBecause) {
    setReachedLocked(undefined);
  }
  const controls =
    settings === undefined ? undefined : { shown: settings, lockedBecause, onChange: onSettings };
  const said = held ?? reachedLocked;
  const slashCommands = settings?.declared.slashCommands ?? [];
  const slashMenu = useSlashMenu({ commands: slashCommands, draft, onDraft });
  return (
    <>
      {said === undefined ? null : (
        <p role="status" className="px-3 text-[13px] text-pretty text-muted-foreground">
          {said}
        </p>
      )}
      <div className="relative flex flex-col">
        {slashMenu.menu}
        {docked}
        <div className="rounded-2xl border bg-card shadow-lg transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
          <textarea
            aria-label={text("session.messageBox")}
            {...slashMenu.field}
            placeholder={placeholderOf(harness, running, slashCommands.length > 0)}
            rows={1}
            value={draft}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (!slashMenu.onKeyDown(event)) {
                onKeyDown(event);
              }
            }}
            className="field-sizing-content block max-h-[30dvh] min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/80"
          />
          <div
            {...(controls === undefined ? null : { "data-session-settings": "" })}
            className="flex min-w-0 flex-wrap items-center gap-0.5 px-2 pb-2"
          >
            {controls === undefined ? null : (
              <LockableSettingsGroup lockedBecause={lockedBecause} onReach={setReachedLocked}>
                <ModeControls {...controls} />
              </LockableSettingsGroup>
            )}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-0.5">
              {controls === undefined ? null : (
                <LockableSettingsGroup
                  lockedBecause={optionsLockedBecause}
                  onReach={setReachedLocked}
                >
                  <OptionControls {...controls} lockedBecause={optionsLockedBecause} />
                </LockableSettingsGroup>
              )}
              <SendOrStop
                empty={empty}
                running={running}
                sendable={!empty && held === undefined && !settling}
                onStop={onStop}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  );
};
