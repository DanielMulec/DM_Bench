import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { ErrorBoundary, ThrowsWhenListed } from "@dm-bench/ui/error-boundary";
import { FolderIcon, LockIcon, XIcon } from "@dm-bench/ui/icons";
import { Switch } from "@dm-bench/ui/switch";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useId } from "react";
import type { ReactNode } from "react";

import { folderNameOf } from "../client.ts";
import type { HeldProject, ListedProject, SettingsAt, WindowAtoms } from "../client.ts";
import type { BenchSettings } from "../shapes.ts";
import { text } from "../texts.ts";

interface SettingRowProps {
  readonly label: string;
  /** What the setting does, in a sentence. */
  readonly about: string;
  readonly on: boolean;
  /** Why the switch is locked, while it is. */
  readonly locked?: string | undefined;
  readonly onChange: (on: boolean) => void;
}

const SettingRow = ({ label, about, on, locked, onChange }: SettingRowProps) => {
  const id = useId();
  return (
    <div data-setting={label} className="flex items-start gap-6 px-4 py-3.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span id={`${id}-label`} className="text-sm font-medium">
          {label}
        </span>
        <p id={`${id}-about`} className="text-[13px] text-pretty text-muted-foreground">
          {about}
        </p>
        {locked === undefined ? null : (
          <p
            id={`${id}-locked`}
            className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted-foreground"
          >
            <LockIcon aria-hidden className="size-3.5 shrink-0" />
            {locked}
          </p>
        )}
      </div>
      <Switch
        className="mt-0.5"
        aria-labelledby={`${id}-label`}
        aria-describedby={locked === undefined ? `${id}-about` : `${id}-about ${id}-locked`}
        checked={on}
        disabled={locked !== undefined}
        onCheckedChange={onChange}
      />
    </div>
  );
};

const Group = ({ children }: { readonly children: ReactNode }) => (
  <div className="divide-y divide-border overflow-hidden rounded-xl border bg-card text-card-foreground">
    {children}
  </div>
);

const BenchRows = ({
  atoms,
  settings,
}: {
  readonly atoms: WindowAtoms;
  readonly settings: BenchSettings;
}) => {
  const change = useAtomSet(atoms.changeBenchSettings);
  return (
    <Group>
      <SettingRow
        label={text("settings.notifications")}
        about={text("settings.notifications.about")}
        on={settings.notifications}
        onChange={(on) => change({ notifications: on })}
      />
      <SettingRow
        label={text("settings.projectTrust")}
        about={text("settings.projectTrust.about")}
        on={settings.projectTrust}
        onChange={(on) => change({ projectTrust: on })}
      />
    </Group>
  );
};

interface ProjectRowsProps {
  readonly atoms: WindowAtoms;
  readonly settings: BenchSettings;
  readonly project: HeldProject;
}

const ProjectRows = ({ atoms, settings, project }: ProjectRowsProps) => {
  const change = useAtomSet(atoms.changeProjectTrust);
  return (
    <section aria-label={folderNameOf(project)} className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <FolderIcon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 className="truncate text-[15px] font-medium">{folderNameOf(project)}</h2>
          <p title={project.folder} className="truncate font-mono text-xs text-muted-foreground">
            {project.folder}
          </p>
        </div>
      </div>
      <Group>
        <SettingRow
          label={text("settings.projectTrust")}
          about={text("settings.projectTrust.ofProject")}
          on={settings.projectTrust && project.projectTrust}
          locked={settings.projectTrust ? undefined : text("settings.projectTrust.locked")}
          onChange={(on) => change({ project: project.ref, on })}
        />
      </Group>
    </section>
  );
};

const projectAt = (
  at: SettingsAt,
  projects: ReadonlyArray<ListedProject>,
): Option.Option<HeldProject> =>
  at._tag === "Project"
    ? Option.fromUndefinedOr(
        projects.find(
          ({ project: { ref } }) =>
            ref.hostId === at.project.hostId && ref.projectId === at.project.projectId,
        )?.project,
      )
    : Option.none();

interface SettingsPageProps {
  readonly atoms: WindowAtoms;
  readonly at: SettingsAt;
  readonly projects: ReadonlyArray<ListedProject>;
}

/**
 * The Settings page in the main area, inside its fault boundary: DM Bench's own settings, or one
 * Project's. A switch shows what the Host reported last, so a change that did not reach the Host
 * leaves it as it was, and the Window's refusal says why.
 */
export const SettingsPage = ({ atoms, at, projects }: SettingsPageProps) => {
  const close = useAtomSet(atoms.closeSettings);
  const reported = AsyncResult.getOrElse(useAtomValue(atoms.benchSettings), () => Option.none());
  const title = text(at._tag === "Project" ? "frame.projectSettings" : "frame.settings");
  const body = (settings: BenchSettings) =>
    at._tag === "Bench" ? (
      <BenchRows atoms={atoms} settings={settings} />
    ) : (
      Option.match(projectAt(at, projects), {
        onNone: () => (
          <p className="text-sm text-muted-foreground">{text("problem.projectGone")}</p>
        ),
        onSome: (project) => <ProjectRows atoms={atoms} settings={settings} project={project} />,
      })
    );
  return (
    <main aria-label={title} className="flex min-h-0 flex-1 flex-col">
      <ErrorBoundary
        surface="mainArea"
        message={text("fault.settingsPage")}
        detail={text("fault.goesOn")}
        retry={text("fault.retry")}
        className="flex-1"
      >
        <header role="banner" className="flex h-12 shrink-0 items-center gap-3 px-4">
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h1>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={text("settings.close")}
            title={text("settings.close")}
            onClick={() => close()}
          >
            <XIcon />
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-6 px-6 pt-4 pb-10">
            <ThrowsWhenListed surface="settingsPage" />
            {Option.match(reported, { onNone: () => null, onSome: body })}
          </div>
        </div>
      </ErrorBoundary>
    </main>
  );
};
