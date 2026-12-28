import type { HarnessAdapter, HostModule } from "@dm-bench/core/host";

/** The Module whose Harness Adapter is the one it makes, changed by `change`. */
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
