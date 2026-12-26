/**
 * The frame of the interface: the empty state, the control that picks a folder, the control
 * that starts a new Session in the open Project, and the main area, which is the Slot for a
 * Module's view.
 */
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { StrictMode } from "react";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";

import { connecting, makeWindowAtoms, openSession, windowInPage } from "../client.ts";
import type { OpenSession, WindowAtoms, WindowState } from "../client.ts";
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

const Refusal = ({ state }: { readonly state: WindowState }) =>
  state._tag === "Connected" && Option.isSome(state.refusal) ? (
    <p role="alert" className="px-3 py-2 text-sm text-destructive">
      {text("frame.refused", { reason: state.refusal.value })}
    </p>
  ) : null;

const EmptyState = ({ atoms }: { readonly atoms: WindowAtoms }) => {
  const pickFolder = useAtomSet(atoms.pickFolder);
  const picking = AsyncResult.isWaiting(useAtomValue(atoms.pickFolder));
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">{text("frame.emptyState.title")}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{text("frame.emptyState.body")}</p>
      <Button size="lg" disabled={picking} onClick={() => pickFolder()}>
        {text("frame.pickFolder")}
      </Button>
    </main>
  );
};

const SessionFrame = ({ atoms, MainView, open }: FrameProps & { readonly open: OpenSession }) => {
  const pickFolder = useAtomSet(atoms.pickFolder);
  const startSession = useAtomSet(atoms.startSession);
  const picking = AsyncResult.isWaiting(useAtomValue(atoms.pickFolder));
  const starting = AsyncResult.isWaiting(useAtomValue(atoms.startSession));
  const busy = picking || starting;
  return (
    <>
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h1
          aria-label={text("frame.openProject")}
          title={open.project.folder}
          className="truncate text-sm font-medium"
        >
          {folderName(open.project.folder)}
        </h1>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" disabled={busy} onClick={() => pickFolder()}>
            {text("frame.pickFolder")}
          </Button>
          <Button disabled={busy} onClick={() => startSession()}>
            {text("frame.newSession")}
          </Button>
        </div>
      </header>
      <main aria-label={text("frame.mainArea")} className="min-h-0 flex-1 overflow-auto">
        {MainView === undefined ? null : <MainView open={open} />}
      </main>
    </>
  );
};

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
        return <Status>{text("frame.unreachable", { reason: state.reason })}</Status>;
      case "Connected":
        return Option.isSome(open) ? (
          <SessionFrame atoms={atoms} MainView={MainView} open={open.value} />
        ) : (
          <EmptyState atoms={atoms} />
        );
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
export const mountWindow = (
  root: Element,
  modules: ReadonlyArray<WindowModule>,
  client: Parameters<typeof makeWindowAtoms>[0] = windowInPage,
): void => {
  const atoms = makeWindowAtoms(client);
  createRoot(root).render(
    <StrictMode>
      <RegistryProvider>
        <Frame atoms={atoms} MainView={mainViewOf(modules)} />
      </RegistryProvider>
    </StrictMode>,
  );
};
