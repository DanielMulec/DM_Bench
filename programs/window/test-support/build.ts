/**
 * Builds the Window's interface before its journeys run, so that they run the build.
 */
import { join } from "node:path";
import { build } from "vite-plus";

export default async function buildWindow(): Promise<void> {
  const root = join(import.meta.dirname, "..");
  await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "warn" });
}
