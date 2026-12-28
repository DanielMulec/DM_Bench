/**
 * What the Window's journeys need beside the browser: the build of the Window's interface,
 * served as the Shell loads it, and the real Hosts it connects to. Runs in Node.
 */
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import type { Plugin } from "vite-plus";

import { installShellName, windowPagePath } from "./page-names.ts";

export { hostCommands } from "./hosts.ts";

/** The global setup that builds the Window's interface before the journeys run. */
export const buildBeforeJourneys = join(import.meta.dirname, "build.ts");

const built = join(import.meta.dirname, "../dist");
const servedUnder = windowPagePath.slice(0, windowPagePath.lastIndexOf("/") + 1);
const contentTypes: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
};

// The one stand-in: before the page's own script runs, the journey that holds the page in
// a frame puts its stand-in for the Shell's channel where the Shell's preload would.
const withShellStandIn = (html: string) =>
  html.replace("<head>", `<head>\n<script>window.parent.${installShellName}(window);</script>`);

// The part of the Shell's content security policy on styles: the page's own stylesheets only.
const stylePolicy = "style-src 'self'";

/**
 * Serves the build of the Window's interface under the path of its page, its page under the
 * Shell's policy for styles.
 */
export const windowPageForJourneys = (): Plugin => ({
  name: "dm-bench:window-page-for-journeys",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const { pathname } = new URL(request.url ?? "/", "http://page");
      if (!pathname.startsWith(servedUnder)) {
        next();
        return;
      }
      const file = normalize(join(built, pathname.slice(servedUnder.length)));
      if (!file.startsWith(built)) {
        next();
        return;
      }
      void readFile(file).then((content) => {
        response.setHeader(
          "Content-Type",
          contentTypes[extname(file)] ?? "application/octet-stream",
        );
        if (pathname === windowPagePath) {
          response.setHeader("Content-Security-Policy", stylePolicy);
        }
        response.end(pathname === windowPagePath ? withShellStandIn(content.toString()) : content);
      }, next);
    });
  },
});
