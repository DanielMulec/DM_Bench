/**
 * Serves the Window's page to the Window's journeys as the Shell loads it, with the one
 * stand-in of these tests: before the page's own script runs, the test that holds the page
 * in a frame puts its stand-in for the Shell's channel where the Shell's preload would.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Plugin } from "vite-plus";

import { installShellName, windowPagePath } from "./page-names.ts";

const indexHtml = join(import.meta.dirname, "../index.html");

export const windowPageForJourneys = (): Plugin => ({
  name: "dm-bench:window-page-for-journeys",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const url = request.url ?? "/";
      if (new URL(url, "http://page").pathname !== windowPagePath) {
        next();
        return;
      }
      void readFile(indexHtml, "utf8")
        .then((html) =>
          server.transformIndexHtml(
            url,
            html.replace(
              "<head>",
              `<head>\n<script>window.parent.${installShellName}(window);</script>`,
            ),
            windowPagePath,
          ),
        )
        .then((html) => {
          response.setHeader("Content-Type", "text/html");
          response.end(html);
        }, next);
    });
  },
});
