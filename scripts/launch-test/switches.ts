import { accessSync, constants, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { stderr } from "node:process";
import { parseArgs } from "node:util";

const isExecutableFile = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const isAppFolder = (path: string): boolean =>
  existsSync(path) &&
  statSync(path).isDirectory() &&
  existsSync(join(path, "package.json")) &&
  statSync(join(path, "package.json")).isFile();

const refuse = (message: string): never => {
  stderr.write(`${message}\n`);
  process.exit(2);
};

const switches = {
  executable: { type: "string" },
  app: { type: "string" },
  "no-sandbox": { type: "boolean", default: false },
} as const;

const parseSwitches = () => {
  try {
    return parseArgs({ options: switches, strict: true }).values;
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
};

/** What the launch test was started with; it ends here, with the reason, when that is not usable. */
export const readSwitches = () => {
  const values = parseSwitches();
  const executable = resolve(values.executable ?? refuse("Name the executable with --executable."));
  if (!isExecutableFile(executable)) {
    refuse(`${executable} is no executable file.`);
  }
  const appFolder = values.app === undefined ? undefined : resolve(values.app);
  if (appFolder !== undefined && !isAppFolder(appFolder)) {
    refuse(`${appFolder} is no built app: no folder with a package.json.`);
  }
  return { appFolder, executable, noSandbox: values["no-sandbox"] };
};
