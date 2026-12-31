import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@dm-bench/ui/button";
import { throwWhenListed } from "@dm-bench/ui/error-boundary";
import { FolderIcon, LockIcon, XIcon } from "@dm-bench/ui/icons";
import { Select } from "@dm-bench/ui/select";
import { Switch } from "@dm-bench/ui/switch";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useId } from "react";
import type { ReactNode } from "react";

import { folderNameOf } from "../client.ts";
import type { HeldProject, SettingsAt, WindowAtoms } from "../client.ts";
import { EnterWhileTurnRuns, IdleMinutes } from "../shapes.ts";
import type { BenchSettings, IdleTime } from "../shapes.ts";
import { text } from "../texts.ts";

interface SettingRowProps {
  readonly label: string;
  /** What the setting does, in a sentence. */
  readonly about: string;
  /** Why the control is locked, while it is. */
  readonly locked?: string | undefined;
  /** The row's control, given the ids of the label and of what describes it. */
  readonly control: (ids: {
    readonly labelledBy: string;
    readonly describedBy: string;
  }) => ReactNode;
}

const SettingRow = ({ label, about, locked, control }: SettingRowProps) => {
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
      {control({
        labelledBy: `${id}-label`,
        describedBy: locked === undefined ? `${id}-about` : `${id}-about ${id}-locked`,
      })}
    </div>
  );
};

interface SwitchRowProps {
  readonly label: string;
  readonly about: string;
  readonly on: boolean;
  readonly locked?: string | undefined;
  readonly onChange: (on: boolean) => void;
}

const SwitchRow = ({ label, about, on, locked, onChange }: SwitchRowProps) => (
  <SettingRow
    label={label}
    about={about}
    locked={locked}
    control={({ labelledBy, describedBy }) => (
      <Switch
        className="mt-0.5"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        checked={on}
        disabled={locked !== undefined}
        onCheckedChange={onChange}
      />
    )}
  />
);

const idleTimes: ReadonlyArray<IdleTime> = [...IdleMinutes.literals, null];

const textKeyEndOf = (idleTime: IdleTime) => (idleTime === null ? "never" : idleTime);

const pickValueOf = (idleTime: IdleTime): string => String(textKeyEndOf(idleTime));

const IdleTimeRow = ({
  idleTime,
  onPick,
}: {
  readonly idleTime: IdleTime;
  readonly onPick: (idleTime: IdleTime) => void;
}) => (
  <SettingRow
    label={text("settings.idleTime")}
    about={text("settings.idleTime.about")}
    control={({ describedBy }) => (
      <Select
        label={text("settings.idleTime")}
        describedBy={describedBy}
        value={pickValueOf(idleTime)}
        options={idleTimes.map((each) => ({
          value: pickValueOf(each),
          label: text(`settings.idleTime.${textKeyEndOf(each)}`),
        }))}
        onPick={(picked) => {
          const chosen = idleTimes.find((each) => pickValueOf(each) === picked);
          if (chosen !== undefined) {
            onPick(chosen);
          }
        }}
        className="-mt-1.5 -mr-1 w-32 shrink-0"
      />
    )}
  />
);

const EnterRow = ({
  enter,
  onPick,
}: {
  readonly enter: EnterWhileTurnRuns;
  readonly onPick: (enter: EnterWhileTurnRuns) => void;
}) => (
  <SettingRow
    label={text("settings.enter")}
    about={text("settings.enter.about")}
    control={({ describedBy }) => (
      <Select
        label={text("settings.enter")}
        describedBy={describedBy}
        value={enter}
        options={EnterWhileTurnRuns.literals.map((value) => ({
          value,
          label: text(`settings.enter.${value}`),
        }))}
        onPick={onPick}
        className="-mt-1.5 -mr-1 w-44 shrink-0"
      />
    )}
  />
);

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
      <SwitchRow
        label={text("settings.notifications")}
        about={text("settings.notifications.about")}
        on={settings.notifications}
        onChange={(on) => change({ notifications: on })}
      />
      <SwitchRow
        label={text("settings.projectTrust")}
        about={text("settings.projectTrust.about")}
        on={settings.projectTrust}
        onChange={(on) => change({ projectTrust: on })}
      />
      <IdleTimeRow idleTime={settings.idleTime} onPick={(idleTime) => change({ idleTime })} />
      <EnterRow
        enter={settings.enterWhileTurnRuns}
        onPick={(enterWhileTurnRuns) => change({ enterWhileTurnRuns })}
      />
      <SwitchRow
        label={text("settings.continueCutTurns")}
        about={text("settings.continueCutTurns.about")}
        on={settings.continueCutTurns}
        onChange={(on) => change({ continueCutTurns: on })}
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
        <SwitchRow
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

interface SettingsPageProps {
  readonly atoms: WindowAtoms;
  readonly at: SettingsAt;
  /** The Project the page is at, while the list holds it; none at DM Bench's own settings. */
  readonly project: Option.Option<HeldProject>;
}

export const settingsTitleOf = (at: SettingsAt): string =>
  text(at._tag === "Project" ? "frame.projectSettings" : "frame.settings");

/**
 * The Settings page, which the frame sets inside the main area's fault boundary: DM Bench's own
 * settings, or one Project's. A switch shows what the Host reported last, so a change that did
 * not reach the Host leaves it as it was, and the Window's refusal says why.
 */
export const SettingsPage = ({ atoms, at, project }: SettingsPageProps) => {
  throwWhenListed("settingsPage");
  const close = useAtomSet(atoms.closeSettings);
  const reported = AsyncResult.getOrElse(useAtomValue(atoms.benchSettings), () => Option.none());
  const body = (settings: BenchSettings) =>
    at._tag === "Bench" ? (
      <BenchRows atoms={atoms} settings={settings} />
    ) : (
      Option.match(project, {
        onNone: () => (
          <p className="text-sm text-muted-foreground">{text("problem.projectGone")}</p>
        ),
        onSome: (held) => <ProjectRows atoms={atoms} settings={settings} project={held} />,
      })
    );
  return (
    <>
      <header role="banner" className="flex h-12 shrink-0 items-center gap-3 px-4">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{settingsTitleOf(at)}</h1>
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
          {Option.match(reported, { onNone: () => null, onSome: body })}
        </div>
      </div>
    </>
  );
};
