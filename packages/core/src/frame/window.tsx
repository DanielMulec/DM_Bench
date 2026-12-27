/**
 * The frame of the interface, as variant A of the session view's prototype draws it: the
 * empty state, the sidebar with the Projects and their Sessions, and the main area with the
 * open Session's title above the Slot for a Module's view. Why the Host or the Shell refused
 * something shows over the frame, which it never moves, until it is dismissed or the next
 * request succeeds.
 */
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { FolderIcon, FolderPlusIcon, PlusIcon, TriangleAlertIcon, XIcon } from "@dm-bench/ui/icons";
import {
  Sidebar as SidebarFrame,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
} from "@dm-bench/ui/sidebar";
import { Switch } from "@dm-bench/ui/switch";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode, useId, useState } from "react";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";

import {
  connecting,
  folderNameOf,
  listedProjects,
  makeWindowAtoms,
  openSession,
  seenSession,
  sessionKey,
  windowInPage,
} from "../client.ts";
import type {
  ListedProject,
  OpenSession,
  Problem,
  SessionRef,
  WindowAtoms,
  WindowState,
} from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";
import { text } from "../texts.ts";
import { SessionRow, titleOf } from "./session-row.tsx";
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

/**
 * Why the Host or the Shell refused what the user asked, in a layer over the frame at its
 * top, so that nothing under it moves when it comes or goes; dismissed by its button.
 */
const Refusal = ({ state }: { readonly state: WindowState }) => {
  const [dismissed, setDismissed] = useState<Problem | undefined>(undefined);
  if (state._tag !== "Connected" || Option.isNone(state.refusal)) {
    return null;
  }
  const problem = state.refusal.value;
  return problem === dismissed ? null : (
    <div
      role="alert"
      className="fixed top-14 left-1/2 z-40 flex w-max max-w-[min(34rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-2.5 rounded-xl border border-destructive/30 bg-popover py-2 pr-2 pl-3.5 text-sm text-popover-foreground shadow-lg"
    >
      <TriangleAlertIcon aria-hidden className="mt-1 size-4 shrink-0 text-destructive" />
      <p className="min-w-0 flex-1 py-0.5 text-pretty">{problemText(problem)}</p>
      <Button
        variant="ghost"
        size="icon-xs"
        className="mt-0.5"
        aria-label={text("frame.dismiss")}
        title={text("frame.dismiss")}
        onClick={() => setDismissed(problem)}
      >
        <XIcon />
      </Button>
    </div>
  );
};

/**
 * The control that picks a folder, which waits while a folder is being opened: a button with
 * words in the empty state, an icon button in the sidebar's head.
 */
const PickFolder = ({
  atoms,
  busy = false,
  compact = false,
}: {
  readonly atoms: WindowAtoms;
  readonly busy?: boolean;
  readonly compact?: boolean;
}) => {
  const pickFolder = useAtomSet(atoms.pickFolder);
  const picking = AsyncResult.isWaiting(useAtomValue(atoms.pickFolder));
  return compact ? (
    <Button
      variant="ghost"
      size="icon-sm"
      className="text-muted-foreground"
      aria-label={text("frame.pickFolder")}
      title={text("frame.pickFolder")}
      disabled={busy || picking}
      onClick={() => pickFolder()}
    >
      <FolderPlusIcon />
    </Button>
  ) : (
    <Button size="lg" disabled={busy || picking} onClick={() => pickFolder()}>
      <FolderPlusIcon />
      {text("frame.pickFolder")}
    </Button>
  );
};

const EmptyState = ({ atoms }: { readonly atoms: WindowAtoms }) => (
  <main className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
    <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
      <FolderIcon aria-hidden className="size-5" />
    </span>
    <div className="flex flex-col gap-1.5">
      <h1 className="text-xl font-medium tracking-tight text-balance">
        {text("frame.emptyState.title")}
      </h1>
      <p className="max-w-sm text-sm text-pretty text-muted-foreground">
        {text("frame.emptyState.body")}
      </p>
    </div>
    <PickFolder atoms={atoms} />
  </main>
);

/**
 * The switch for notifications at the sidebar's foot, which shows what the Host reports and
 * nothing before it has: a click asks the Host for the change, and the switch changes once
 * the Host reports it. It names its state for a screen reader and on hover.
 */
const NotificationsSwitch = ({ atoms }: { readonly atoms: WindowAtoms }) => {
  const reported = AsyncResult.getOrElse(useAtomValue(atoms.benchSettings), () => Option.none());
  const change = useAtomSet(atoms.changeBenchSettings);
  const label = useId();
  return Option.match(reported, {
    onNone: () => null,
    onSome: ({ notifications }) => {
      const state = text(notifications ? "frame.notifications.on" : "frame.notifications.off");
      return (
        <SidebarFooter>
          <label className="flex flex-1 items-center justify-between gap-2 text-[13px] text-muted-foreground">
            <span id={label}>{text("frame.notifications")}</span>
            <Switch
              aria-labelledby={label}
              aria-description={state}
              title={state}
              checked={notifications}
              onCheckedChange={(checked) => change({ notifications: checked })}
            />
          </label>
        </SidebarFooter>
      );
    },
  });
};

/**
 * The sidebar: DM Bench's name with the control that picks a folder, then the Projects in the
 * order they were added, each by its folder's name with the full path on hover and the
 * control that starts a new Session in it, with its Sessions under it, the one with the
 * newest activity first, and at its foot the switch for notifications. A click on a Session
 * opens it; the open one is marked.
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
  const openRow = useAtomSet(atoms.open);
  const rename = useAtomSet(atoms.rename);
  const deleteSession = useAtomSet(atoms.delete);
  const openKey = Option.getOrUndefined(Option.map(open, sessionKey));
  const seenKey = Option.getOrUndefined(Option.map(seen, sessionKey));
  return (
    <SidebarFrame aria-label={text("frame.sidebar")}>
      <SidebarHeader>
        <span className="text-[15px] font-semibold tracking-tight">{text("window.title")}</span>
        <PickFolder atoms={atoms} busy={starting} compact />
      </SidebarHeader>
      <SidebarContent>
        <ul>
          {projects.map(({ project, sessions }) => {
            const name = folderNameOf(project);
            const newSession = text("frame.newSessionIn", { project: name });
            return (
              <SidebarGroup key={project.ref.projectId} data-project={project.ref.projectId}>
                <SidebarGroupLabel>
                  <FolderIcon aria-hidden />
                  <span title={project.folder} className="min-w-0 flex-1 truncate">
                    {name}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground"
                    aria-label={newSession}
                    title={newSession}
                    disabled={starting}
                    onClick={() => startSession(project.ref.projectId)}
                  >
                    <PlusIcon />
                  </Button>
                </SidebarGroupLabel>
                <SidebarMenu aria-label={name}>
                  {sessions.map((session) => (
                    <SessionRow
                      key={session.ref.sessionId}
                      session={session}
                      harness={harness}
                      isOpen={sessionKey(session.ref) === openKey}
                      seenNow={sessionKey(session.ref) === seenKey}
                      onOpen={() => openRow(session.ref)}
                      onRename={(title) => rename({ ref: session.ref, title })}
                      onDelete={() => deleteSession(session.ref)}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            );
          })}
        </ul>
      </SidebarContent>
      <NotificationsSwitch atoms={atoms} />
    </SidebarFrame>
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
    <header className="flex h-12 shrink-0 items-center gap-3 px-4">
      <h1 className="min-w-0 truncate text-sm font-medium">{titleOf(open.session)}</h1>
      <h2
        aria-label={text("frame.openProject")}
        title={open.project.folder}
        className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <FolderIcon aria-hidden className="size-3.5" />
        {folderNameOf(open.project)}
      </h2>
    </header>
    <main aria-label={text("frame.mainArea")} className="min-h-0 flex-1">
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
    className="flex flex-1 items-center justify-center p-6 text-center text-sm text-pretty text-muted-foreground"
  >
    <p>{text("frame.noSessionOpen")}</p>
  </main>
);

const Status = ({ children }: { readonly children: string }) => (
  <main className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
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
