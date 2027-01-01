import { Effect } from "effect";

import type { AgentSdk } from "../agent-sdk.ts";

export const modeNoting = (sdk: AgentSdk) => {
  const started: Array<{
    readonly permissionMode: unknown;
    readonly bypass: unknown;
    readonly sparesTasks: unknown;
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
            sparesTasks: params.options.perTaskStopAffordance,
          }),
        ),
        sdk.query(params),
      ),
  };
  return { sdk: noting, started };
};
