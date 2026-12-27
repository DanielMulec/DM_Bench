/**
 * The message box, as variant A of the session view's prototype draws it: a rounded card that
 * floats at the foot of the column, with the ring of the interface while it has the focus, a
 * field that grows with its text, and under it the Permission Mode and Plan at its start and
 * the Harness Options and a round Send at its end, wrapping onto a second line where the
 * column is narrow. While a Turn runs and nothing is written, Stop takes Send's place; once
 * something is written, it stands beside Send. Send is greyed out while there is nothing to
 * send, or while the message is held, for the reason said above the box. While a Turn runs,
 * what the Session is set to is greyed out, with the reason on hover, and above the box once
 * the user reaches for it.
 */
import { text } from "@dm-bench/core/texts";
import type { HarnessDescription, SettingsChange, SettingsOfSession } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ArrowUpIcon, SquareIcon } from "@dm-bench/ui/icons";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { ModeControls, OptionControls } from "./settings-controls.tsx";

// The words in the empty field: the Harness's name, and while a Turn runs that takes a
// message, that it takes one.
const placeholderOf = (harness: HarnessDescription | null, running: boolean): string => {
  if (harness === null) {
    return text("session.messageBox");
  }
  return running && harness.capabilities.includes("messageWhileTurnRuns")
    ? text("session.messageBox.placeholderWhileWorking", { harness: harness.name })
    : text("session.messageBox.placeholder", { harness: harness.name });
};

/**
 * A group of the controls of what the Session is set to: while they are locked, the reason
 * shows on hover over them, and reaching for one of them says it above the box.
 */
const SettingsGroup = ({
  lockedBecause,
  onReach,
  children,
}: {
  readonly lockedBecause: string | undefined;
  readonly onReach: () => void;
  readonly children: ReactNode;
}) => (
  <div
    className="flex min-w-0 flex-wrap items-center gap-0.5"
    title={lockedBecause}
    onPointerDown={lockedBecause === undefined ? undefined : onReach}
  >
    {children}
  </div>
);

/**
 * Send and Stop: Stop while a Turn runs, in Send's place while nothing is written and beside
 * it once something is.
 */
const SendOrStop = ({
  empty,
  running,
  sendable,
  onStop,
}: {
  readonly empty: boolean;
  readonly running: boolean;
  /** Whether what is written can be sent now. */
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

export const MessageBox = ({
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
}: {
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
}) => {
  const empty = draft.trim().length === 0;
  const lockedBecause = running ? text("session.settings.turnRunning") : undefined;
  // Whether the user reached for a control that the running Turn locks; forgotten once the
  // Turn has ended.
  const [reached, setReached] = useState(false);
  if (reached && !running) {
    setReached(false);
  }
  const controls =
    settings === undefined ? undefined : { shown: settings, lockedBecause, onChange: onSettings };
  const said = held ?? (reached ? lockedBecause : undefined);
  return (
    <>
      {said === undefined ? null : (
        <p role="status" className="px-3 text-[13px] text-pretty text-muted-foreground">
          {said}
        </p>
      )}
      <div className="rounded-2xl border bg-card shadow-lg transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
        <textarea
          aria-label={text("session.messageBox")}
          placeholder={placeholderOf(harness, running)}
          rows={1}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
          className="field-sizing-content block max-h-[30dvh] min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/80"
        />
        <div
          {...(controls === undefined ? null : { "data-session-settings": "" })}
          className="flex min-w-0 flex-wrap items-center gap-0.5 px-2 pb-2"
        >
          {controls === undefined ? null : (
            <SettingsGroup lockedBecause={lockedBecause} onReach={() => setReached(true)}>
              <ModeControls {...controls} />
            </SettingsGroup>
          )}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-0.5">
            {controls === undefined ? null : (
              <SettingsGroup lockedBecause={lockedBecause} onReach={() => setReached(true)}>
                <OptionControls {...controls} />
              </SettingsGroup>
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
    </>
  );
};
