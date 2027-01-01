import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const readSnippet = async <A>(
  file: string,
  isSnippet: (value: unknown) => value is A,
): Promise<A> => {
  const loaded: unknown = await import(pathToFileURL(resolve(file)).href);
  const snippet =
    typeof loaded === "object" && loaded !== null && "default" in loaded
      ? loaded.default
      : undefined;
  if (!isSnippet(snippet)) {
    throw new Error(`${file} exports no function as its default.`);
  }
  return snippet;
};
