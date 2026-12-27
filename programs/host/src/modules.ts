import type { HostModule } from "@dm-bench/core/host";
import { claudeCodeAdapter } from "@dm-bench/harness-claude-code/host";

export const hostModules: ReadonlyArray<HostModule> = [claudeCodeAdapter()];
