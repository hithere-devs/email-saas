import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Another copy can run beside this one: WEB_HOST=127.0.0.1 WEB_PORT=3100 PORT=4100 pnpm dev
const host = process.env.WEB_HOST ?? "localhost";
const api = `http://localhost:${process.env.PORT ?? 4000}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  server: {
    host,
    port: Number(process.env.WEB_PORT ?? 3000),
    strictPort: true,
    proxy: { "/api": api, "/t/": api, "/mcp": api, "/.well-known": api },
  },
  test: { environment: "jsdom" },
});
