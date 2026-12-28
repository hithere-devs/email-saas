import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const api = "http://localhost:4000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  server: {
    host: "localhost",
    port: 3000,
    strictPort: true,
    proxy: { "/api": api, "/t/": api },
  },
  test: { environment: "jsdom" },
});
