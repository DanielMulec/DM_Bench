import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import { ErrorBoundary } from "@dm-bench/ui/error-boundary";
import { FolderIcon, FolderPlusIcon } from "@dm-bench/ui/icons";
import { NoStyleElements } from "@dm-bench/ui/no-style-elements";
import {
  Sidebar as SidebarFrame,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
} from "@dm-bench/ui/sidebar";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode } from "react";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";

import {
  connecting,
  folderNameOf,
  heldProject,
  listedProjects,
  makeWindowAtoms,
  openSession,
  seenSession,
  sessionKey,
  windowInPage,
} from "../client.ts";
import type {
  Held,
  ListedProject,
  OpenSession,
  SessionRef,
  SettingsAt,
  WindowAtoms,
} from "../client.ts";
import type { HarnessDescription } from "../shapes.ts";
import { text } from "../texts.ts";
import { ProjectLabel } from "./project-label.tsx";
import { problemText, Refusal } from "./refusal.tsx";
import { SessionRow, titleOf } from "./session-row.tsx";
import { SettingsPage, settingsTitleOf } from "./settings-page.tsx";
import { SidebarFoot } from "./sidebar-foot.tsx";
import { mainViewOf } from "./slots.ts";
import type { MainViewProps, WindowModule } from "./slots.ts";

interface FrameProps {
  readonly atoms: WindowAtoms;
  /** What fills the Slot for the view in the main area, if a Module fills it. */
  readonly MainView: ComponentType<MainViewProps> | undefined;
}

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

interface SidebarProps {
  readonly atoms: WindowAtoms;
  readonly projects: ReadonlyArray<ListedProject>;
  /** The Harness that sending a message reaches, whose files a delete leaves alone. */
  readonly harness: HarnessDescription | null;
  readonly open: Option.Option<SessionRef>;
  /** The Session the user sees now, if the Window is in front with one open. */
  readonly seen: Option.Option<SessionRef>;
  readonly settings: Option.Option<SettingsAt>;
}

const Sidebar = ({ atoms, projects, harness, open, seen, settings }: SidebarProps) => {
  const startSession = useAtomSet(atoms.startSession);
  const starting = AsyncResult.isWaiting(useAtomValue(atoms.startSession));
  const openRow = useAtomSet(atoms.open);
  const rename = useAtomSet(atoms.rename);
  const deleteSession = useAtomSet(atoms.delete);
  const openSettings = useAtomSet(atoms.openSettings);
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
          {projects.map(({ project, sessions }) => (
            <SidebarGroup key={project.ref.projectId} data-project={project.ref.projectId}>
              <ProjectLabel
                project={project}
                starting={starting}
                onNewSession={() => startSession(project.ref.projectId)}
                onOpenSettings={() => openSettings({ _tag: "Project", project: project.ref })}
              />
              <SidebarMenu aria-label={folderNameOf(project)}>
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
          ))}
        </ul>
      </SidebarContent>
      <SidebarFoot
        settingsOpen={Option.exists(settings, (at) => at._tag === "Bench")}
        onOpenSettings={() => openSettings({ _tag: "Bench" })}
      />
    </SidebarFrame>
  );
};

const SessionFrame = ({
  MainView,
  open,
  harness,
  covered,
}: {
  readonly MainView: FrameProps["MainView"];
  readonly open: OpenSession;
  readonly harness: HarnessDescription | null;
  readonly covered: boolean;
}) => {
  const head = (
    <header role="banner" className="flex h-12 shrink-0 items-center gap-3 px-4">
      <h1 className="min-w-0 truncate text-sm font-medium">{titleOf(open.session)}</h1>
      {/* The folder's name takes at most two fifths of the head and is cut short before the
          title is, as T3 Code cuts its project's name in a thread's head (#88,
          `references/t3code/apps/web/src/components/chat/ChatHeader.tsx:289-312`). */}
      <h2
        aria-label={text("frame.openProject")}
        title={open.project.folder}
        className="flex max-w-[40%] min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      >
        <FolderIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{folderNameOf(open.project)}</span>
      </h2>
    </header>
  );
  return (
    <main aria-label={text("frame.mainArea")} className="flex min-h-0 flex-1 flex-col">
      <ErrorBoundary
        key={sessionKey(open.session.ref)}
        surface="mainArea"
        message={text("fault.mainArea")}
        detail={text("fault.goesOn")}
        retry={text("fault.retry")}
        className="flex-1"
      >
        {MainView === undefined ? (
          head
        ) : (
          <MainView open={open} harness={harness} head={head} covered={covered} />
        )}
      </ErrorBoundary>
    </main>
  );
};

const NoSessionOpen = () => (
  <main
    aria-label={text("frame.mainArea")}
    className="flex flex-1 items-center justify-center p-6 text-center text-sm text-pretty text-muted-foreground"
  >
    <p>{text("frame.noSessionOpen")}</p>
  </main>
);

const projectOf = (held: Held, at: SettingsAt) =>
  at._tag === "Project" ? heldProject(held, at.project) : Option.none();

const Status = ({ children }: { readonly children: string }) => (
  <main className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
    <p role="status">{children}</p>
  </main>
);

const Frame = ({ atoms, MainView }: FrameProps) => {
  const state = AsyncResult.getOrElse(useAtomValue(atoms.state), () => connecting);
  const inFront = AsyncResult.getOrElse(useAtomValue(atoms.inFront), () => false);
  const closeSettings = useAtomSet(atoms.closeSettings);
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
            <ErrorBoundary
              surface="sidebar"
              message={text("fault.sidebar")}
              detail={text("fault.goesOn")}
              retry={text("fault.retry")}
              className="w-64 shrink-0 border-r border-sidebar-border bg-sidebar"
            >
              <Sidebar
                atoms={atoms}
                projects={projects}
                harness={state.harness}
                open={Option.isSome(state.settings) ? Option.none() : state.open}
                seen={seenSession(state, inFront)}
                settings={state.settings}
              />
            </ErrorBoundary>
            <div className="relative flex min-w-0 flex-1 flex-col">
              <div
                inert={Option.isSome(state.settings)}
                className={cn(
                  "flex min-h-0 flex-1 flex-col",
                  Option.isSome(state.settings) && "invisible",
                )}
              >
                {Option.isSome(open) ? (
                  <SessionFrame
                    MainView={MainView}
                    open={open.value}
                    harness={state.harness}
                    covered={Option.isSome(state.settings)}
                  />
                ) : (
                  <NoSessionOpen />
                )}
              </div>
              {Option.match(state.settings, {
                onNone: () => null,
                onSome: (at) => (
                  <main
                    aria-label={settingsTitleOf(at)}
                    className="absolute inset-0 flex flex-col bg-background"
                  >
                    <ErrorBoundary
                      surface="mainArea"
                      message={text("fault.settingsPage")}
                      detail={text("fault.goesOn")}
                      retry={text("fault.retry")}
                      close={{ label: text("fault.close"), onClose: () => closeSettings() }}
                      className="flex-1"
                    >
                      <SettingsPage atoms={atoms} at={at} project={projectOf(state.held, at)} />
                    </ErrorBoundary>
                  </main>
                ),
              })}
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
 * registering list, as Variant A of the session view's prototype draws it (#10), with no
 * `<style>` element of the shared library's parts.
 */
export const mountWindow = (root: Element, modules: ReadonlyArray<WindowModule>): void => {
  const atoms = makeWindowAtoms(windowInPage);
  document.title = text("window.title");
  createRoot(root).render(
    <StrictMode>
      <NoStyleElements>
        <RegistryProvider>
          <Frame atoms={atoms} MainView={mainViewOf(modules, { runtime: atoms.runtime })} />
        </RegistryProvider>
      </NoStyleElements>
    </StrictMode>,
  );
};
