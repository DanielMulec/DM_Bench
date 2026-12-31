import type { HarnessAdapter, HostModule } from "@dm-bench/core/host";

import { claudeCodeAdapter } from "../host.ts";
import type { AgentSdk } from "../host.ts";
import { refuseTheUsersFolder } from "./users-folder.ts";

refuseTheUsersFolder(process.env["CLAUDE_CONFIG_DIR"]);

export const withAdapter = (
  module: HostModule,
  change: (adapter: HarnessAdapter) => HarnessAdapter,
): HostModule => {
  const { harnessAdapter } = module;
  return harnessAdapter === undefined
    ? module
    : { ...module, harnessAdapter: (host) => change(harnessAdapter(host)) };
};

export const withoutTitles = (module: HostModule): HostModule =>
  withAdapter(module, ({ makeTitle: _made, ...adapter }) => adapter);

export const withoutTrust = (module: HostModule): HostModule =>
  withAdapter(module, ({ recordTrust: _recorded, ...adapter }) => adapter);

/** The Claude Code Harness Adapter on `sdk`, recording no trust, as `change` makes it. */
export const adapterWithoutTrust = (
  sdk: AgentSdk,
  change: (module: HostModule) => HostModule = (module) => module,
): HostModule => change(withoutTrust(claudeCodeAdapter({ sdk })));
