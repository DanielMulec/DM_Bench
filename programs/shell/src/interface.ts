/**
 * Serves the build of the Window's interface under the interface's scheme, each answer
 * with the content security policy.
 */
import { protocol } from "electron";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

import { interfaceScheme } from "./safety.ts";

const contentTypes: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** Serves the files of the build folder, and nothing outside it. */
export const serveInterface = (buildFolder: string, policy: string): void => {
  const root = normalize(buildFolder + sep);
  protocol.handle(interfaceScheme, async (request) => {
    try {
      const file = normalize(join(root, decodeURIComponent(new URL(request.url).pathname)));
      if (request.method !== "GET" || !file.startsWith(root)) {
        return new Response(null, { status: 404 });
      }
      return new Response(await readFile(file), {
        headers: {
          "Content-Type": contentTypes[extname(file)] ?? "application/octet-stream",
          "Content-Security-Policy": policy,
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
};
