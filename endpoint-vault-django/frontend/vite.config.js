import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: React runs on :5173 and forwards API calls to Django on :8000.
// Prod: `npm run build` -> dist/, which Django serves itself (one server, one domain).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/django-admin": "http://127.0.0.1:8000",
      "/static": "http://127.0.0.1:8000",
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
