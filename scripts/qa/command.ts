import { argv, exit, stderr } from "node:process";

const misused = 2;

export const runCommand = async (
  usage: string,
  work: (args: ReadonlyArray<string>) => Promise<number | undefined>,
): Promise<never> => {
  let code: number | undefined;
  try {
    code = await work(argv.slice(2));
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return exit(1);
  }
  if (code === undefined) {
    stderr.write(`Usage: ${usage}\n`);
  }
  return exit(code ?? misused);
};
