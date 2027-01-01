import type { OptionPicks, PermissionMode } from "@dm-bench/core/shapes";

import type { HostOptions, LeftAtTheHandOver, RunningHost } from "./hosts.ts";
import type { FileChanges } from "./repositories.ts";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    startHost: (options?: HostOptions) => Promise<RunningHost>;
    advanceClock: (url: string, millis: number) => Promise<void>;
    stopHost: (url: string) => Promise<void>;
    stopHostMovingClock: (url: string) => Promise<void>;
    endHosts: () => Promise<void>;
    hostLog: () => Promise<string>;
    forgetHostLog: () => Promise<void>;
    recordedMessage: (recording?: string) => Promise<string>;
    recordedMessages: (recording?: string) => Promise<ReadonlyArray<string>>;
    recordedSettings: (recording?: string) => Promise<{
      readonly permissionMode: PermissionMode;
      readonly plan: boolean;
      readonly picks: OptionPicks;
    }>;
    recordedImages: (
      recording: string,
    ) => Promise<ReadonlyArray<{ readonly type: string; readonly base64: string }>>;
    saveItemOfUnknownKind: (dataFolder: string, sessionId: string) => Promise<void>;
    /**
     * Rewrites what a stopped Host saved into what a crash leaves, `marked` says whether after the
     * message's first mark; what then stands there.
     */
    leaveAsKilledAtTheHandOver: (
      dataFolder: string,
      message: string,
      marked: boolean,
    ) => Promise<LeftAtTheHandOver>;
    addUsersOwnCommand: (url: string, command: string) => Promise<void>;
    readByTheHarness: (url: string, message: string) => Promise<boolean>;
    copyDataFolder: (
      dataFolder: string,
      hostId?: string,
    ) => Promise<{ readonly dataFolder: string; readonly hostId: string }>;
    makeRepository: (files: Readonly<Record<string, string>>, name?: string) => Promise<string>;
    makeFolder: (files: Readonly<Record<string, string>>) => Promise<string>;
    changeRepository: (folder: string, changes: FileChanges) => Promise<void>;
    /** Commits the changes in an upstream of the repository's own and pulls them into it. */
    pullInto: (folder: string, changes: FileChanges) => Promise<void>;
    /** The names at the folder's top, those of its subfolders among them. */
    filesIn: (folder: string) => Promise<ReadonlyArray<string>>;
    snapshotsIn: (folder: string) => Promise<number>;
    unmakeRepository: (folder: string) => Promise<void>;
    replaceStoredImage: (dataFolder: string, id: string, base64: string) => Promise<void>;
    settleBackgroundTasks: (
      dataFolder: string,
      sessionId: string,
      closing: "failed" | "interrupted",
      endLine: string,
      forgetOpeners: boolean,
    ) => Promise<void>;
    removeStoredImage: (dataFolder: string, id: string) => Promise<void>;
    removeSnapshots: (folder: string) => Promise<ReadonlyArray<readonly [string, string]>>;
    restoreSnapshots: (
      folder: string,
      refs: ReadonlyArray<readonly [string, string]>,
    ) => Promise<void>;
  }
}
