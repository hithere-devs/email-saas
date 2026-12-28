import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tracking only happens when the server has a public address.
  test: { env: { APP_URL: "https://mail.example", TRACKING_URL: "", TRACKING_SECRET: "" } },
});
