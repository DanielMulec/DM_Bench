import { text } from "@dm-bench/core/texts";
import type { TextKey } from "@dm-bench/core/texts";
import type {
  EnterWhileTurnRuns,
  HarnessDescription,
  PermissionMode,
  SettingsChange,
  SettingsOfSession,
  Turn,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ArrowUpIcon, CheckIcon, SquareIcon } from "@dm-bench/ui/icons";
import type { ClipboardEvent, KeyboardEvent, ReactNode, RefObject } from "react";

import type { AttachedImage, WhileTurnRuns } from "../client.ts";
import { AttachButton } from "./attach-button.tsx";
import { BoxNotices } from "./box-notices.tsx";
import { AttachedThumbnails } from "./attached-thumbnails.tsx";
import type { ImageAt } from "./host-image.tsx";
import { HeldBackNotice, NextMessageModeNotice } from "./quiet-notices.tsx";
import { ModeControls, OptionControls } from "./settings-controls.tsx";
import type { SlashMenu } from "./slash-menu.tsx";

const enterTexts = {
  queue: "session.messageBox.enterQueues",
  send: "session.messageBox.enterSends",
} as const satisfies Record<EnterWhileTurnRuns, TextKey>;

const enterText = (whileTurnRuns: WhileTurnRuns | null): string | null => {
  if (whileTurnRuns === null || whileTurnRuns.enter === null) {
    return null;
  }
  return text(
    whileTurnRuns.offersBoth ? enterTexts[whileTurnRuns.enter] : "session.messageBox.waits",
  );
};

const placeholderOf = (
  harness: HarnessDescription | null,
  whileTurnRuns: WhileTurnRuns | null,
  slashCommands: boolean,
  editing: boolean,
): string => {
  if (editing) {
    return text("session.messageBox.editing");
  }
  if (harness === null) {
    return text("session.messageBox");
  }
  const saysWhatEnterDoes = enterText(whileTurnRuns);
  if (saysWhatEnterDoes !== null) {
    return saysWhatEnterDoes;
  }
  return slashCommands
    ? text("session.messageBox.placeholderWithSlashCommands", { harness: harness.name })
    : text("session.messageBox.placeholder", { harness: harness.name });
};

const SettingsGroup = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center gap-0.5">{children}</div>
);

const SendOrStop = ({
  editing,
  empty,
  whileTurnRuns,
  sendable,
  onStop,
}: {
  readonly editing: boolean;
  readonly empty: boolean;
  readonly whileTurnRuns: WhileTurnRuns | null;
  readonly sendable: boolean;
  readonly onStop: () => void;
}) => (
  <>
    {whileTurnRuns === null ? null : (
      <Button
        type="button"
        variant={empty && !editing ? "default" : "outline"}
        size="icon-sm"
        className="ml-1 rounded-full"
        aria-label={text("session.stop")}
        title={text("session.stop")}
        onClick={onStop}
      >
        <SquareIcon aria-hidden className="size-3 fill-current" />
      </Button>
    )}
    {editing ? (
      <Button
        type="submit"
        size="icon-sm"
        className="ml-1 rounded-full"
        aria-label={text("session.messageBox.saveEdit")}
        title={text("session.messageBox.saveEdit")}
        disabled={!sendable}
      >
        <CheckIcon aria-hidden />
      </Button>
    ) : null}
    {editing || (whileTurnRuns !== null && empty) ? null : (
      <Button
        type="submit"
        size="icon-sm"
        className="ml-1 rounded-full"
        aria-label={text("session.send")}
        title={enterText(whileTurnRuns) ?? text("session.send")}
        disabled={!sendable}
      >
        <ArrowUpIcon aria-hidden />
      </Button>
    )}
  </>
);

const AboveTheBox = ({
  heldBack,
  nextMessageMode,
  notices,
}: {
  readonly heldBack: string | null;
  readonly nextMessageMode: PermissionMode | null;
  readonly notices: ReadonlyArray<string>;
}) => (
  <>
    {nextMessageMode === null ? null : <NextMessageModeNotice mode={nextMessageMode} />}
    {heldBack === null ? null : <HeldBackNotice command={heldBack} />}
    <BoxNotices notices={notices} />
  </>
);

const nextMessageModeOf = (
  settings: SettingsOfSession | undefined,
  openTurn: Pick<Turn, "permissionMode"> | undefined,
): PermissionMode | null =>
  settings === undefined ||
  openTurn === undefined ||
  openTurn.permissionMode === settings.settings.permissionMode
    ? null
    : settings.settings.permissionMode;

export const MessageBox = ({
  alert,
  attached,
  docked,
  draft,
  editing,
  field,
  harness,
  heldBack,
  imageAt,
  imagesReady,
  notices,
  onAttach,
  slashMenu,
  onDraft,
  onKeyDown,
  onPaste,
  onRemoveAttached,
  onSettings,
  onStop,
  whileTurnRuns,
  enterKnown,
  settings,
  settling,
  openTurn,
}: {
  /** What stands first above the box, such as why the last request failed. */
  readonly alert: ReactNode;
  /** The images attached to the message, in the order attached. */
  readonly attached: ReadonlyArray<AttachedImage>;
  /** What stands right atop the box, such as the Session's todo list. */
  readonly docked: ReactNode;
  readonly draft: string;
  /** Whether what is written is the edit of a Queued Message, which the main button saves. */
  readonly editing: boolean;
  readonly field: RefObject<HTMLTextAreaElement | null>;
  readonly harness: HarnessDescription | null;
  /** The command DM Bench holds back that the message starts with, or null. */
  readonly heldBack: string | null;
  readonly slashMenu: Pick<SlashMenu, "menu" | "field">;
  readonly imageAt: ImageAt;
  /** Whether it is known which images the message has, and every one is stored. */
  readonly imagesReady: boolean;
  /** What else the user is told above the box, such as why a picked file was not attached. */
  readonly notices: ReadonlyArray<string>;
  readonly onAttach: (files: ReadonlyArray<File>) => void;
  readonly onDraft: (draft: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  readonly onRemoveAttached: (key: string) => void;
  readonly onSettings: (change: SettingsChange) => void;
  readonly onStop: () => void;
  /** What Enter does with the message while a Turn runs, or null while none does. */
  readonly whileTurnRuns: WhileTurnRuns | null;
  /** Whether it is known what Enter does with the message, which a message waits for. */
  readonly enterKnown: boolean;
  /** What the Session is set to, once the Host has told it. */
  readonly settings: SettingsOfSession | undefined;
  /** Whether a change of what the Session is set to is on its way, which a message waits for. */
  readonly settling: boolean;
  /** The Turn that runs, whose Permission Mode is null while it is not known. */
  readonly openTurn: Pick<Turn, "permissionMode"> | undefined;
}) => {
  const empty = draft.trim().length === 0 && attached.length === 0;
  const controls = settings === undefined ? undefined : { shown: settings, onChange: onSettings };

  return (
    <div className="relative flex flex-col gap-2">
      {slashMenu.menu}
      {alert}
      <AboveTheBox
        heldBack={heldBack}
        nextMessageMode={nextMessageModeOf(settings, openTurn)}
        notices={notices}
      />
      <div className="flex flex-col">
        {docked}
        <div className="rounded-2xl border bg-card shadow-lg transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
          <AttachedThumbnails images={attached} imageAt={imageAt} onRemove={onRemoveAttached} />
          <textarea
            ref={field}
            aria-label={text("session.messageBox")}
            {...slashMenu.field}
            placeholder={placeholderOf(
              harness,
              whileTurnRuns,
              (settings?.declared.slashCommands.length ?? 0) > 0,
              editing,
            )}
            rows={1}
            value={draft}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            className="field-sizing-content block max-h-[30dvh] min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/80"
          />
          <div
            {...(controls === undefined ? null : { "data-session-settings": "" })}
            className="flex min-w-0 flex-wrap items-center gap-0.5 px-2 pb-2"
          >
            {harness?.capabilities.includes("images") === true ? (
              <AttachButton onPick={onAttach} />
            ) : null}
            {controls === undefined ? null : (
              <SettingsGroup>
                <ModeControls {...controls} />
              </SettingsGroup>
            )}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-0.5">
              {controls === undefined ? null : (
                <SettingsGroup>
                  <OptionControls {...controls} />
                </SettingsGroup>
              )}
              <SendOrStop
                editing={editing}
                empty={empty}
                whileTurnRuns={whileTurnRuns}
                sendable={
                  !empty &&
                  imagesReady &&
                  heldBack === null &&
                  (editing || (!settling && enterKnown))
                }
                onStop={onStop}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
