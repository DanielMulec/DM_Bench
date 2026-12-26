/**
 * The one list that registers the Modules of the Host program. The Core is handed this
 * list at start and names no Module itself.
 */
import type { HostModule } from "@dm-bench/core/host";
import { claudeCodeAdapter } from "@dm-bench/harness-claude-code/host";

export const hostModules: ReadonlyArray<HostModule> = [claudeCodeAdapter()];
