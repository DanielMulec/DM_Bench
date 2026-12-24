import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  // The phone reaches the Mac over Tailscale, so any host name is fine for this prototype.
  server: { allowedHosts: true },
  preview: { allowedHosts: true },
  plugins: [react({ compiler: true }), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  build: { chunkSizeWarningLimit: 4000 },
})
