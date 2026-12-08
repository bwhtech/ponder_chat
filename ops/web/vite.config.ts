import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type ProxyOptions } from "vite"

// The Go server (ponder-ops --listen 127.0.0.1:3501) serves /api and /auth.
// In dev, Vite proxies both so the console talks to a real backend with HMR.
const OPS_API = process.env.PONDER_OPS_API ?? "http://127.0.0.1:3501"

const proxy: ProxyOptions = {
  target: OPS_API,
  changeOrigin: false,
  // SSE (deploy progress, live logs) must not be buffered or time out.
  timeout: 0,
  proxyTimeout: 0,
}

// https://vite.dev/config/
export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": proxy,
      "/auth": proxy,
      "/healthz": proxy,
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    assetsDir: "assets",
    sourcemap: false,
    // One chunk is fine for an embedded admin console.
    chunkSizeWarningLimit: 1024,
  },
})
