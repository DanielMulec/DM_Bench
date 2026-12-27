/**
 * The frame of the interface: the empty state, the sidebar with the Projects and their
 * Sessions, and the main area with the open Session's title above the Slot for a Module's
 * view.
 */
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode } from "react";
import type { ComponentType, MouseEvent } from "react";
import { createRoot } from "react-dom/client";

import {
  addressOf,
  connecting,
  listedProjects,
  makeWindowAtoms,
  markOf,
  openSession,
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

const folderName = (folder: string): string =>
  folder.split("/").findLast((part) => part !== "") ?? folder;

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
} as const;

/** A Session's mark, with its text for a screen reader and on hover; none when it has none. */
const RowMark = ({ session }: { readonly session: HeldSession }) =>
  Option.match(markOf(session), {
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
 * The sidebar: the control that picks a folder, then the Projects in the order they were
 * added, each by its folder's name with the full path on hover, with the control that starts
 * a new Session in it and its Sessions, the one with the newest activity first, each with its
 * mark and its title on one line. A click on a Session opens it; the open one is marked.
 */
const Sidebar = ({
  atoms,
  projects,
  open,
}: {
  readonly atoms: WindowAtoms;
  readonly projects: ReadonlyArray<ListedProject>;
  readonly open: Option.Option<SessionRef>;
}) => {
  const startSession = useAtomSet(atoms.startSession);
  const starting = AsyncResult.isWaiting(useAtomValue(atoms.startSession));
  const openSession = useAtomSet(atoms.open);
  const openKey = Option.getOrUndefined(Option.map(open, sessionKey));
  return (
    <nav
      aria-label={text("frame.sidebar")}
      className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border p-2"
    >
      <PickFolder atoms={atoms} variant="outline" busy={starting} />
      <ul className="flex flex-col gap-4">
        {projects.map(({ project, sessions }) => {
          const name = folderName(project.folder);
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
                {sessions.map((session) => {
                  const isOpen = sessionKey(session.ref) === openKey;
                  return (
                    <li key={session.ref.sessionId}>
                      <a
                        href={addressOf(session.ref)}
                        data-session={session.ref.sessionId}
                        aria-current={isOpen ? "page" : undefined}
                        onClick={(event) => {
                          if (!leavesClickToBrowser(event)) {
                            event.preventDefault();
                            openSession(session.ref);
                          }
                        }}
                        className={`flex items-center gap-2 rounded-md px-2 py-1 text-sm ${
                          isOpen ? "bg-muted font-medium" : "hover:bg-muted"
                        }`}
                      >
                        <RowMark session={session} />
                        <span className="truncate">{titleOf(session)}</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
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
        {folderName(open.project.folder)}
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
            <Sidebar atoms={atoms} projects={projects} open={state.open} />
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
