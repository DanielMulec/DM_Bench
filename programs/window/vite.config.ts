/**
 * The build of the Window's interface: React with the Oxc React Compiler from the first
 * component, and Tailwind.
 */
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export const windowPlugins = () => [react({ compiler: true }), tailwindcss()];

export default defineConfig({
  base: "./",
  plugins: windowPlugins(),
  build: { outDir: "dist", emptyOutDir: true },
});
