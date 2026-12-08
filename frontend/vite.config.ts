import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// In development the backend runs on port 8000. In production nginx serves
// this app and proxies /api, so the browser only ever talks to one origin.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
