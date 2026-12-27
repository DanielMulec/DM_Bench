import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@dm-bench/ui/alert-dialog";
import { Badge } from "@dm-bench/ui/badge";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import { EllipsisIcon, PencilIcon, Trash2Icon } from "@dm-bench/ui/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@dm-bench/ui/menu";
import {
  SidebarMenuItem,
  SidebarMenuMark,
  sidebarMenuActionClass,
  sidebarMenuButtonClass,
} from "@dm-bench/ui/sidebar";
import { Spinner } from "@dm-bench/ui/spinner";
import { Option } from "effect";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, RefObject } from "react";

import { addressOf, markOf } from "../client.ts";
import type { HeldSession, Mark } from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";
import { text } from "../texts.ts";

/** A Session's title, or for a Session without one, the interface's own words. */
export const titleOf = (session: HeldSession): string => session.title ?? text("frame.untitled");

const markTexts = {
  waitingForUser: "frame.mark.waitingForUser",
  working: "frame.mark.working",
  failed: "frame.mark.failed",
  finishedUnread: "frame.mark.finishedUnread",
} as const;

const MarkLook = ({ mark }: { readonly mark: Mark }) => {
  switch (mark) {
    case "waitingForUser":
      return <Badge variant="attention">{text("frame.mark.waitingForUser.badge")}</Badge>;
    case "working":
      return <Spinner className="size-3" />;
    case "failed":
      return <span className="size-2 rounded-full bg-destructive" />;
    case "finishedUnread":
      return <span className="size-2 rounded-full bg-unread" />;
  }
};

const RowMark = ({ id, mark }: { readonly id: string; readonly mark: Mark }) => (
  <SidebarMenuMark>
    <span
      id={id}
      role="img"
      aria-label={text(markTexts[mark])}
      title={text(markTexts[mark])}
      data-mark={mark}
      className="flex min-w-4 items-center justify-center"
    >
      <MarkLook mark={mark} />
    </span>
  </SidebarMenuMark>
);

const leavesClickToBrowser = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

interface TitleFieldProps {
  readonly session: HeldSession;
  /** Ends the edit with the title written, or none when it is dropped; whether a key ended it. */
  readonly onDone: (title: Option.Option<string>, byKey: boolean) => void;
}

const selectFromStart = (input: HTMLInputElement) => {
  input.setSelectionRange(0, input.value.length, "backward");
  input.scrollLeft = 0;
};

const TitleField = ({ session, onDone }: TitleFieldProps) => {
  const field = useRef<HTMLInputElement>(null);
  // oxlint-disable-next-line dm-bench/no-use-effect -- focuses and selects the rename field in the DOM
  useEffect(() => {
    const input = field.current;
    if (input === null) {
      return;
    }
    input.focus();
    selectFromStart(input);
  }, []);
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      onDone(Option.some(event.currentTarget.value), true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onDone(Option.none(), true);
    }
  };
  return (
    <input
      ref={field}
      aria-label={text("frame.renameField", { session: titleOf(session) })}
      defaultValue={session.title ?? ""}
      placeholder={text("frame.untitled")}
      onKeyDown={keyDown}
      onBlur={() => onDone(Option.none(), false)}
      className={cn(
        sidebarMenuButtonClass,
        "bg-background pr-2 ring-2 ring-ring/50 ring-inset group-focus-within/menu-item:pr-2 group-hover/menu-item:bg-background group-hover/menu-item:pr-2 placeholder:text-muted-foreground focus-visible:ring-2 dark:bg-input/30",
      )}
    />
  );
};

interface DeleteQuestionProps {
  readonly session: HeldSession;
  readonly harness: HarnessDescription | null;
  readonly open: boolean;
  /** What has the focus once the question is gone. */
  readonly returnTo: RefObject<HTMLElement | null>;
  /** Ends the question: whether the user chose Delete. */
  readonly onAnswer: (deleteIt: boolean) => void;
}

const DeleteQuestion = ({ session, harness, open, returnTo, onAnswer }: DeleteQuestionProps) => {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog
      open={open}
      onOpenChange={(opened) => {
        if (!opened) {
          onAnswer(false);
        }
      }}
    >
      <AlertDialogContent initialFocus={cancel} finalFocus={returnTo}>
        <div className="flex flex-col gap-2">
          <AlertDialogTitle>
            {text("frame.deleteQuestion", { session: titleOf(session) })}
          </AlertDialogTitle>
          <AlertDialogDescription render={<div className="flex flex-col gap-1" />}>
            <p>{text("frame.deleteForGood")}</p>
            <p>
              {harness === null
                ? text("frame.deleteHarnessFilesStayUnnamed")
                : text("frame.deleteHarnessFilesStay", { harness: harness.name })}
            </p>
          </AlertDialogDescription>
        </div>
        <AlertDialogFooter>
          <Button
            ref={cancel}
            variant="outline"
            className="focus:border-ring focus:ring-3 focus:ring-ring/50"
            onClick={() => onAnswer(false)}
          >
            {text("frame.deleteCancel")}
          </Button>
          <Button variant="destructive" onClick={() => onAnswer(true)}>
            {text("frame.deleteConfirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export interface SessionRowProps {
  readonly session: HeldSession;
  /** The Harness whose files a delete leaves alone. */
  readonly harness: HarnessDescription | null;
  readonly isOpen: boolean;
  /** Whether the user sees the Session now: open in a Window that is in front. */
  readonly seenNow: boolean;
  readonly onOpen: () => void;
  readonly onRename: (title: string) => void;
  readonly onDelete: () => void;
}

/**
 * A Session's row in the sidebar, as Variant A of the session view's prototype draws it (#10):
 * its title on one line, which a click opens, left-aligned whatever its mark, which stands at
 * the row's end with its text for a screen reader and on hover, and its menu, which shows in
 * the mark's place on hover, on focus and while it is open. The row holds no state of the
 * Window: it says what the user asked through its callbacks.
 *
 * Rename in the menu and a double click on the row put the title into an edit field that takes
 * the row's place at the row's height, with the title chosen from its start. Enter asks for
 * the rename and hands the focus back to the row; Escape drops the edit and does too, and
 * leaving the field drops it.
 *
 * Delete in the menu asks first: the question names the Session's title, says that the Session
 * is removed from DM Bench for good and that the Harness's own conversation files stay, by the
 * name its Harness Adapter gives. Cancel has the focus at first, with the ring of the
 * interface whichever way the question opened; Cancel, Escape and a click beside it change
 * nothing.
 */
export const SessionRow = ({
  session,
  harness,
  isOpen,
  seenNow,
  onOpen,
  onRename,
  onDelete,
}: SessionRowProps) => {
  const [editing, setEditing] = useState(false);
  const [askingToDelete, setAskingToDelete] = useState(false);
  const menuLeavesFocusToChoice = useRef(false);
  const link = useRef<HTMLAnchorElement>(null);
  const focusRowAfterEdit = useRef(false);
  // oxlint-disable-next-line dm-bench/no-use-effect -- hands the focus back to the row in the DOM
  useEffect(() => {
    if (!editing && focusRowAfterEdit.current) {
      focusRowAfterEdit.current = false;
      link.current?.focus();
    }
  }, [editing]);
  const editEnded = useRef(true);
  const markId = useId();
  const title = titleOf(session);
  const mark = Option.getOrUndefined(markOf(session, seenNow));
  const startEdit = () => {
    editEnded.current = false;
    setEditing(true);
  };
  const done = (written: Option.Option<string>, byKey: boolean) => {
    if (editEnded.current) {
      return;
    }
    editEnded.current = true;
    focusRowAfterEdit.current = byKey;
    setEditing(false);
    if (Option.isSome(written)) {
      onRename(written.value);
    }
  };
  return (
    <SidebarMenuItem>
      {editing ? (
        <TitleField session={session} onDone={done} />
      ) : (
        <a
          ref={link}
          href={addressOf(session.ref)}
          data-session={session.ref.sessionId}
          aria-current={isOpen ? "page" : undefined}
          aria-label={title}
          aria-describedby={mark === undefined ? undefined : markId}
          onClick={(event) => {
            if (!leavesClickToBrowser(event)) {
              event.preventDefault();
              onOpen();
            }
          }}
          onDoubleClick={(event) => {
            if (!leavesClickToBrowser(event)) {
              startEdit();
            }
          }}
          className={sidebarMenuButtonClass}
        >
          <span
            data-title=""
            className={cn(
              "min-w-0 flex-1 truncate",
              mark === "finishedUnread" && "font-semibold",
              mark === undefined && !isOpen && "text-sidebar-foreground/80",
            )}
          >
            {title}
          </span>
          {mark === undefined ? null : <RowMark id={markId} mark={mark} />}
        </a>
      )}
      <Menu
        onOpenChange={(opened) => {
          if (opened) {
            menuLeavesFocusToChoice.current = false;
          }
        }}
      >
        <MenuTrigger
          aria-label={text("frame.sessionMenu", { session: title })}
          title={text("frame.sessionMenu", { session: title })}
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className={cn(sidebarMenuActionClass, editing && "hidden")}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuContent align="end" finalFocus={() => !menuLeavesFocusToChoice.current}>
          <MenuItem
            onClick={() => {
              menuLeavesFocusToChoice.current = true;
              startEdit();
            }}
          >
            <PencilIcon />
            {text("frame.rename")}
          </MenuItem>
          <MenuItem
            variant="destructive"
            onClick={() => {
              menuLeavesFocusToChoice.current = true;
              setAskingToDelete(true);
            }}
          >
            <Trash2Icon />
            {text("frame.delete")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <DeleteQuestion
        session={session}
        harness={harness}
        open={askingToDelete}
        returnTo={link}
        onAnswer={(deleteIt) => {
          setAskingToDelete(false);
          if (deleteIt) {
            onDelete();
          }
        }}
      />
    </SidebarMenuItem>
  );
};
