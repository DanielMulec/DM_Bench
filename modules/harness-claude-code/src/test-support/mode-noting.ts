import { Effect } from "effect";

import type { AgentSdk } from "../agent-sdk.ts";

/** Notes how each query of `sdk` starts: its mode, whether it may bypass permissions, and stops. */
export const modeNoting = (sdk: AgentSdk) => {
  const started: Array<{
    readonly permissionMode: unknown;
    readonly bypass: unknown;
    readonly stopsOneByOne: unknown;
  }> = [];
  const noting: AgentSdk = {
    startUp: sdk.startUp,
    queryOnce: sdk.queryOnce,
    renameSession: sdk.renameSession,
    readTitle: sdk.readTitle,
    query: (params) =>
      Effect.andThen(
        Effect.sync(() =>
          started.push({
            permissionMode: params.options.permissionMode,
            bypass: params.options.allowDangerouslySkipPermissions,
            stopsOneByOne: params.options.perTaskStopAffordance,
          }),
        ),
        sdk.query(params),
      ),
  };
  return { sdk: noting, started };
};
