/**
 * The build of the Shell's preload: one CommonJS script, as a sandboxed page's preload has
 * to be, with Electron left to the page's own `require`.
 */
import { defineConfig } from "vite-plus";

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    lib: { entry: "src/preload.ts", formats: ["cjs"], fileName: () => "preload.cjs" },
    rolldownOptions: { external: ["electron"] },
  },
});
