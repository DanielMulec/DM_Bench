/**
 * The frame of the interface: the empty state, the sidebar with the Projects and their
 * Sessions, and the main area with the open Session's title above the Slot for a Module's
 * view.
 */
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@dm-bench/ui/alert-dialog";
import { Button } from "@dm-bench/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@dm-bench/ui/menu";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode, useEffect, useRef, useState } from "react";
import type { ComponentType, KeyboardEvent, MouseEvent } from "react";
import { createRoot } from "react-dom/client";

import {
  addressOf,
  connecting,
  folderNameOf,
  listedProjects,
  makeWindowAtoms,
  markOf,
  openSession,
  seenSession,
  sessionKey,
  windowInPage,
} from "../client.ts";
import type {
  HeldSession,
  ListedProject,
  Mark,
  OpenSession,
  Problem,
  SessionRef,
  WindowAtoms,
  WindowState,
} from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";
import { text } from "../texts.ts";
import { mainViewOf } from "./slots.ts";
import type { MainViewProps, WindowModule } from "./slots.ts";

interface FrameProps {
  readonly atoms: WindowAtoms;
  /** What fills the Slot for the view in the main area, if a Module fills it. */
  readonly MainView: ComponentType<MainViewProps> | undefined;
}

// The interface's words for each reason the Host refuses a rename.
const renameRefusalTexts = {
  titleEmpty: "problem.renameRefused.titleEmpty",
  sessionNotFound: "problem.renameRefused.sessionNotFound",
} as const;

const problemText = (problem: Problem): string => {
  switch (problem._tag) {
    case "NoShellChannel":
      return text("problem.noShellChannel");
    case "ShellFailed":
      return text("problem.shellFailed", { detail: problem.detail });
    case "HostRefused":
      return text("problem.hostRefused", { detail: problem.detail });
    case "ProjectGone":
      return text("problem.projectGone");
    case "RenameRefused":
      return text(renameRefusalTexts[problem.reason]);
    case "HostUnreachable":
      return text("problem.hostUnreachable", { detail: problem.detail });
  }
};

const Refusal = ({ state }: { readonly state: WindowState }) =>
  state._tag === "Connected" && Option.isSome(state.refusal) ? (
    <p role="alert" className="px-3 py-2 text-sm text-destructive">
      {problemText(state.refusal.value)}
    </p>
  ) : null;

/** The control that picks a folder, which waits while a folder is being opened. */
const PickFolder = ({
  atoms,
  busy = false,
  variant,
  size,
}: {
  readonly atoms: WindowAtoms;
  readonly busy?: boolean;
  readonly variant?: "default" | "outline";
  readonly size?: "default" | "lg";
}) => {
  const pickFolder = useAtomSet(atoms.pickFolder);
  const picking = AsyncResult.isWaiting(useAtomValue(atoms.pickFolder));
  return (
    <Button variant={variant} size={size} disabled={busy || picking} onClick={() => pickFolder()}>
      {text("frame.pickFolder")}
    </Button>
  );
};

const EmptyState = ({ atoms }: { readonly atoms: WindowAtoms }) => (
  <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
    <h1 className="text-lg font-semibold">{text("frame.emptyState.title")}</h1>
    <p className="max-w-sm text-sm text-muted-foreground">{text("frame.emptyState.body")}</p>
    <PickFolder atoms={atoms} size="lg" />
  </main>
);

// A Session without a title is named in the interface's own words.
const titleOf = (session: HeldSession): string => session.title ?? text("frame.untitled");

// Each mark's text, for a screen reader and on hover, and its look.
const marks = {
  waitingForUser: { text: "frame.mark.waitingForUser", look: "bg-primary ring-2 ring-primary/30" },
  working: { text: "frame.mark.working", look: "animate-pulse bg-muted-foreground" },
  failed: { text: "frame.mark.failed", look: "bg-destructive" },
  finishedUnread: { text: "frame.mark.finishedUnread", look: "bg-sky-500" },
} as const;

/**
 * A Session's mark, with its text for a screen reader and on hover; none when it has none.
 * `seenNow` while the user sees the Session.
 */
const RowMark = ({
  session,
  seenNow,
}: {
  readonly session: HeldSession;
  readonly seenNow: boolean;
}) =>
  Option.match(markOf(session, seenNow), {
    onNone: () => null,
    onSome: (mark: Mark) => (
      <span
        role="img"
        aria-label={text(marks[mark].text)}
        title={text(marks[mark].text)}
        data-mark={mark}
        className={`size-2 shrink-0 rounded-full ${marks[mark].look}`}
      />
    ),
  });

// Whether a click asks the browser for something of its own, such as a new window, which
// the Window leaves to the browser.
const leavesClickToBrowser = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/**
 * The field in a Session's row in which the user edits its title, with the title in it,
 * chosen. Enter asks the Host to rename the Session; Escape and leaving the field drop the
 * edit. The row shows the new title once the Host reports it.
 */
const TitleField = ({
  session,
  onDone,
}: {
  readonly session: HeldSession;
  /** Ends the edit with the title written, or none when it is dropped; whether a key ended it. */
  readonly onDone: (title: Option.Option<string>, byKey: boolean) => void;
}) => {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  // A key that picks or drops what an input method composes belongs to the composing.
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
      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    />
  );
};

/**
 * The question before a Session is deleted: it names the Session's title, says that the
 * Session is removed from DM Bench for good and that the Harness's own conversation files
 * stay, by the name its Harness Adapter gives. Cancel has the focus at first; Cancel, Escape
 * and a click beside it change nothing.
 */
const DeleteQuestion = ({
  session,
  harness,
  open,
  onAnswer,
}: {
  readonly session: HeldSession;
  readonly harness: HarnessDescription | null;
  readonly open: boolean;
  /** Ends the question: whether the user chose Delete. */
  readonly onAnswer: (deleteIt: boolean) => void;
}) => {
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
      <AlertDialogContent initialFocus={cancel}>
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
        <div className="flex justify-end gap-2">
          <Button ref={cancel} variant="outline" onClick={() => onAnswer(false)}>
            {text("frame.deleteCancel")}
          </Button>
          <Button
            className="bg-destructive text-white hover:bg-destructive/80"
            onClick={() => onAnswer(true)}
          >
            {text("frame.deleteConfirm")}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * A Session's row: its mark and its title on one line, which a click opens, and its menu.
 * Rename in the menu and a double click on the row put the title into an edit field in the
 * row; Delete in the menu asks first.
 */
const SessionEntry = ({
  atoms,
  session,
  harness,
  isOpen,
  seenNow,
}: {
  readonly atoms: WindowAtoms;
  readonly session: HeldSession;
  readonly harness: HarnessDescription | null;
  readonly isOpen: boolean;
  /** Whether the user sees the Session now: open in a Window that is in front. */
  readonly seenNow: boolean;
}) => {
  const openSession = useAtomSet(atoms.open);
  const rename = useAtomSet(atoms.rename);
  const deleteSession = useAtomSet(atoms.delete);
  const [editing, setEditing] = useState(false);
  const [askingToDelete, setAskingToDelete] = useState(false);
  // A menu closed with Rename leaves the focus in the edit field, and does not hand it back
  // to its button, which would end the edit at once.
  const choseRename = useRef(false);
  // An edit that Enter or Escape ended hands the focus back to the row.
  const link = useRef<HTMLAnchorElement>(null);
  const focusBack = useRef(false);
  useEffect(() => {
    if (!editing && focusBack.current) {
      focusBack.current = false;
      link.current?.focus();
    }
  }, [editing]);
  // An edit ends once: the field's leaving after Enter or Escape ends nothing more.
  const ended = useRef(true);
  const title = titleOf(session);
  const startEdit = () => {
    ended.current = false;
    setEditing(true);
  };
  const done = (written: Option.Option<string>, byKey: boolean) => {
    if (ended.current) {
      return;
    }
    ended.current = true;
    choseRename.current = false;
    focusBack.current = byKey;
    setEditing(false);
    if (Option.isSome(written)) {
      rename({ ref: session.ref, title: written.value });
    }
  };
  return (
    <li className="flex items-center gap-1">
      {editing ? (
        <TitleField session={session} onDone={done} />
      ) : (
        <a
          ref={link}
          href={addressOf(session.ref)}
          data-session={session.ref.sessionId}
          aria-current={isOpen ? "page" : undefined}
          onClick={(event) => {
            if (!leavesClickToBrowser(event)) {
              event.preventDefault();
              openSession(session.ref);
            }
          }}
          onDoubleClick={(event) => {
            if (!leavesClickToBrowser(event)) {
              startEdit();
            }
          }}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-sm ${
            isOpen ? "bg-muted font-medium" : "hover:bg-muted"
          }`}
        >
          <RowMark session={session} seenNow={seenNow} />
          <span className="truncate">{title}</span>
        </a>
      )}
      <Menu>
        <MenuTrigger
          aria-label={text("frame.sessionMenu", { session: title })}
          title={text("frame.sessionMenu", { session: title })}
        >
          {text("frame.sessionMenuMark")}
        </MenuTrigger>
        <MenuContent finalFocus={() => !choseRename.current}>
          <MenuItem
            onClick={() => {
              choseRename.current = true;
              startEdit();
            }}
          >
            {text("frame.rename")}
          </MenuItem>
          <MenuItem onClick={() => setAskingToDelete(true)}>{text("frame.delete")}</MenuItem>
        </MenuContent>
      </Menu>
      <DeleteQuestion
        session={session}
        harness={harness}
        open={askingToDelete}
        onAnswer={(deleteIt) => {
          setAskingToDelete(false);
          if (deleteIt) {
            deleteSession(session.ref);
          }
        }}
      />
    </li>
  );
};

/**
 * The switch for notifications, which shows what the Host reports and nothing before it has:
 * a click asks the Host for the change, and the switch changes once the Host reports it. It
 * names its state for a screen reader and on hover.
 */
const NotificationsSwitch = ({ atoms }: { readonly atoms: WindowAtoms }) => {
  const reported = AsyncResult.getOrElse(useAtomValue(atoms.benchSettings), () => Option.none());
  const change = useAtomSet(atoms.changeBenchSettings);
  return Option.match(reported, {
    onNone: () => null,
    onSome: ({ notifications }) => {
      const state = text(notifications ? "frame.notifications.on" : "frame.notifications.off");
      return (
        <label className="mt-auto flex items-center gap-1.5 px-2 py-1 text-sm">
          <input
            type="checkbox"
            role="switch"
            aria-description={state}
            title={state}
            checked={notifications}
            onChange={(event) => change({ notifications: event.target.checked })}
          />
          {text("frame.notifications")}
        </label>
      );
    },
  });
};

/**
 * The sidebar: the control that picks a folder, then the Projects in the order they were
 * added, each by its folder's name with the full path on hover, with the control that starts
 * a new Session in it and its Sessions, the one with the newest activity first, each with its
 * mark and its title on one line, and at its foot the switch for notifications. A click on a
 * Session opens it; the open one is marked.
 */
const Sidebar = ({
  atoms,
  projects,
  harness,
  open,
  seen,
}: {
  readonly atoms: WindowAtoms;
  readonly projects: ReadonlyArray<ListedProject>;
  /** The Harness that sending a message reaches, whose files a delete leaves alone. */
  readonly harness: HarnessDescription | null;
  readonly open: Option.Option<SessionRef>;
  /** The Session the user sees now, if the Window is in front with one open. */
  readonly seen: Option.Option<SessionRef>;
}) => {
  const startSession = useAtomSet(atoms.startSession);
  const starting = AsyncResult.isWaiting(useAtomValue(atoms.startSession));
  const openKey = Option.getOrUndefined(Option.map(open, sessionKey));
  const seenKey = Option.getOrUndefined(Option.map(seen, sessionKey));
  return (
    <nav
      aria-label={text("frame.sidebar")}
      className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border p-2"
    >
      <PickFolder atoms={atoms} variant="outline" busy={starting} />
      <ul className="flex flex-col gap-4">
        {projects.map(({ project, sessions }) => {
          const name = folderNameOf(project);
          const newSession = text("frame.newSessionIn", { project: name });
          return (
            <li key={project.ref.projectId} data-project={project.ref.projectId}>
              <div className="flex items-center gap-1 px-2">
                <span
                  title={project.folder}
                  className="truncate text-xs font-semibold text-muted-foreground"
                >
                  {name}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  aria-label={newSession}
                  title={newSession}
                  disabled={starting}
                  onClick={() => startSession(project.ref.projectId)}
                >
                  {text("frame.newSessionMark")}
                </Button>
              </div>
              <ul aria-label={name} className="flex flex-col">
                {sessions.map((session) => (
                  <SessionEntry
                    key={session.ref.sessionId}
                    atoms={atoms}
                    session={session}
                    harness={harness}
                    isOpen={sessionKey(session.ref) === openKey}
                    seenNow={sessionKey(session.ref) === seenKey}
                  />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <NotificationsSwitch atoms={atoms} />
    </nav>
  );
};

/** The main area with the open Session: its title and its Project's folder name above the view. */
const SessionFrame = ({
  MainView,
  open,
  harness,
}: {
  readonly MainView: FrameProps["MainView"];
  readonly open: OpenSession;
  readonly harness: HarnessDescription | null;
}) => (
  <>
    <header className="flex items-baseline gap-2 border-b border-border px-3 py-2">
      <h1 className="truncate text-sm font-medium">{titleOf(open.session)}</h1>
      <h2
        aria-label={text("frame.openProject")}
        title={open.project.folder}
        className="shrink-0 truncate text-xs text-muted-foreground"
      >
        {folderNameOf(open.project)}
      </h2>
    </header>
    <main aria-label={text("frame.mainArea")} className="min-h-0 flex-1 overflow-auto">
      {/* A Session that is opened is opened afresh: the view of the one left ends with it. */}
      {MainView === undefined ? null : (
        <MainView key={sessionKey(open.session.ref)} open={open} harness={harness} />
      )}
    </main>
  </>
);

/** The main area with Projects and no open Session. */
const NoSessionOpen = () => (
  <main
    aria-label={text("frame.mainArea")}
    className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground"
  >
    <p>{text("frame.noSessionOpen")}</p>
  </main>
);

const Status = ({ children }: { readonly children: string }) => (
  <main className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
    <p role="status">{children}</p>
  </main>
);

const Frame = ({ atoms, MainView }: FrameProps) => {
  const state = AsyncResult.getOrElse(useAtomValue(atoms.state), () => connecting);
  const inFront = AsyncResult.getOrElse(useAtomValue(atoms.inFront), () => false);
  const open = openSession(state);
  const body = () => {
    switch (state._tag) {
      case "Connecting":
        return <Status>{text("frame.connecting")}</Status>;
      case "Unreachable":
        return <Status>{problemText(state.problem)}</Status>;
      case "Connected": {
        const projects = listedProjects(state.held, state.hostId);
        if (projects.length === 0) {
          return <EmptyState atoms={atoms} />;
        }
        return (
          <div className="flex min-h-0 flex-1">
            <Sidebar
              atoms={atoms}
              projects={projects}
              harness={state.harness}
              open={state.open}
              seen={seenSession(state, inFront)}
            />
            <div className="flex min-w-0 flex-1 flex-col">
              {Option.isSome(open) ? (
                <SessionFrame MainView={MainView} open={open.value} harness={state.harness} />
              ) : (
                <NoSessionOpen />
              )}
            </div>
          </div>
        );
      }
    }
  };
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <Refusal state={state} />
      {body()}
    </div>
  );
};

/**
 * Shows the Window's interface in a page's root element, with the Modules of the program's
 * registering list. The Window connects to the Host the Shell's channel names.
 */
export const mountWindow = (root: Element, modules: ReadonlyArray<WindowModule>): void => {
  const atoms = makeWindowAtoms(windowInPage);
  document.title = text("window.title");
  createRoot(root).render(
    <StrictMode>
      <RegistryProvider>
        <Frame atoms={atoms} MainView={mainViewOf(modules, { runtime: atoms.runtime })} />
      </RegistryProvider>
    </StrictMode>,
  );
};
