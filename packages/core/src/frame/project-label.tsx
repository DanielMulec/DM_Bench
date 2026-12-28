import { Button } from "@dm-bench/ui/button";
import { EllipsisIcon, FolderIcon, PlusIcon, SettingsIcon } from "@dm-bench/ui/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@dm-bench/ui/menu";
import { SidebarGroupLabel } from "@dm-bench/ui/sidebar";

import { folderNameOf } from "../client.ts";
import type { HeldProject } from "../client.ts";
import { text } from "../texts.ts";

interface ProjectLabelProps {
  readonly project: HeldProject;
  /** Whether a Session is being started, while no other can be. */
  readonly starting: boolean;
  readonly onNewSession: () => void;
  readonly onOpenSettings: () => void;
}

/**
 * A Project's row in the sidebar: its folder's name, the "…" menu that leads to its settings,
 * shown on hover, on focus and while it is open, and the control for a new Session.
 */
export const ProjectLabel = ({
  project,
  starting,
  onNewSession,
  onOpenSettings,
}: ProjectLabelProps) => {
  const name = folderNameOf(project);
  const newSession = text("frame.newSessionIn", { project: name });
  const more = text("frame.projectMenu", { project: name });
  return (
    <SidebarGroupLabel className="group/project">
      <FolderIcon aria-hidden />
      <span title={project.folder} className="min-w-0 flex-1 truncate">
        {name}
      </span>
      <Menu>
        <MenuTrigger
          aria-label={more}
          title={more}
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100"
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onClick={onOpenSettings}>
            <SettingsIcon />
            {text("frame.projectSettings")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <Button
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground"
        aria-label={newSession}
        title={newSession}
        disabled={starting}
        onClick={onNewSession}
      >
        <PlusIcon />
      </Button>
    </SidebarGroupLabel>
  );
};
