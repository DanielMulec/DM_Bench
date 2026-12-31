import type { Browser, Page } from "playwright";

import type { ConnectionFaults } from "./connection-faults.ts";
import type { Asking } from "./host-client.ts";
import type { photographer } from "./window.ts";

/** What a snippet of `scripts/qa/drive.ts` drives the Window with. */
export interface Driving extends ReturnType<typeof photographer> {
  readonly page: Page;
  readonly browser: Browser;
  /** What stood after the snippet's file. */
  readonly args: ReadonlyArray<string>;
  /** Asks the Host as a second Client. */
  readonly askHost: <A>(asking: Asking<A>) => Promise<A>;
  /** Loads the page again with a stand-in between it and the Host. */
  readonly withFaults: () => Promise<ConnectionFaults>;
  readonly log: (...told: ReadonlyArray<unknown>) => void;
}

type DriveSnippet = (driving: Driving) => Promise<void>;

export const isDriveSnippet = (value: unknown): value is DriveSnippet =>
  typeof value === "function";
