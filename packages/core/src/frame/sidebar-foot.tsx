import { Button } from "@dm-bench/ui/button";
import { SettingsIcon } from "@dm-bench/ui/icons";
import { SidebarFooter } from "@dm-bench/ui/sidebar";

import { text } from "../texts.ts";

interface SidebarFootProps {
  /** Whether the Settings page is open at DM Bench's own settings. */
  readonly settingsOpen: boolean;
  readonly onOpenSettings: () => void;
}

/** The foot of the sidebar: the gear that opens the Settings page, alone. */
export const SidebarFoot = ({ settingsOpen, onOpenSettings }: SidebarFootProps) => (
  <SidebarFooter className="px-2">
    <Button
      variant="ghost"
      aria-current={settingsOpen ? "page" : undefined}
      className="w-full justify-start gap-2 px-2 text-[13px] font-normal max-md:h-11 max-md:text-sm text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground dark:hover:bg-sidebar-accent/60"
      onClick={onOpenSettings}
    >
      <SettingsIcon aria-hidden />
      {text("frame.settings")}
    </Button>
  </SidebarFooter>
);
